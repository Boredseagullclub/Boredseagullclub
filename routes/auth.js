const express = require('express');
const { ethers } = require('ethers');
const router = express.Router();
const {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse
} = require('@simplewebauthn/server');

const User = require('../models/User');
const WebAuthnChallenge = require('../models/WebAuthnChallenge'); 
const jwt = require('jsonwebtoken');
const { verifySwapSignature } = require('../services/SignatureService');
const { passkeySuccessCounter } = require('../services/metrics');

const RP_ID = process.env.RP_ID || 'localhost';
const RP_NAME = 'Seagull Exchange';
const ORIGIN = process.env.FRONTEND_URL || 'http://localhost:3000';

function signToken(user) {
  return jwt.sign(
    { userId: user._id, publicAddress: user.publicAddress },
    process.env.JWT_SECRET,
    { expiresIn: '7d' }
  );
}

// 1. Registration Start
router.post('/passkey/register/start', async (req, res) => {
  try {
    const { publicAddress, signature, nonce, timestamp, chain, publicKey } = req.body;

    if (!signature || !nonce || !timestamp || !chain || !publicAddress) {
      return res.status(400).json({ error: 'Missing required authentication fields' });
    }

    const isValid = await verifySwapSignature({
      walletAddress: publicAddress,
      publicKey,
      signature,
      fromToken: 'registration',
      toToken: 'passkey',
      amount: '0',
      nonce,
      timestamp,
      chain
    });

    if (!isValid) {
      return res.status(401).json({ error: 'Invalid wallet signature – ownership not verified' });
    }

    // Atomic Find or Create
    let user = await User.findOneAndUpdate(
      { publicAddress: publicAddress.toLowerCase() },
      { $setOnInsert: { publicAddress: publicAddress.toLowerCase(), balances: {} } },
      { upsert: true, new: true }
    );

    const options = generateRegistrationOptions({
      rpName: RP_NAME,
      rpID: RP_ID,
      userID: user._id.toString(),
      userName: publicAddress,
      userDisplayName: `${publicAddress.slice(0, 6)}...${publicAddress.slice(-4)}`,
      attestation: 'none',
      excludeCredentials: user.passkeys.map(cred => ({
        id: cred.credentialID,
        type: 'public-key',
        transports: cred.transports || [],
      })),
      authenticatorSelection: {
        residentKey: 'required',
        userVerification: 'preferred',
      },
    });

     const normalizedAddress = publicAddress.toLowerCase();

    // Atomically set challenge without full document version collisions
    await WebAuthnChallenge.findOneAndUpdate(
      { publicAddress: normalizedAddress },
      { challenge: options.challenge, createdAt: Date.now() },
      { upsert: true, new: true }
    );

    res.json(options);
  } catch (err) {
    console.error("Reg Start Error:", err);
    res.status(500).json({ error: 'Internal server error during registration start' });
  }
});

// 2. Registration Finish
router.post('/passkey/register/finish', async (req, res) => {
  try {
    const { publicAddress, response } = req.body;
    if (!publicAddress || !response) {
      return res.status(400).json({ error: 'Missing registration payload' });
    }

        // WITH THIS:
    const normalizedAddress = publicAddress.toLowerCase();
    const challengeRecord = await WebAuthnChallenge.findOneAndDelete({ publicAddress: normalizedAddress });
    const expectedChallenge = challengeRecord ? challengeRecord.challenge : null;

    if (!expectedChallenge) {
      return res.status(400).json({ error: 'No pending registration session found or challenge expired' });
    }

    const user = await User.findOne({ publicAddress: normalizedAddress });
    if (!user) {
      return res.status(404).json({ error: 'User account not found' });
    }


    const verification = await verifyRegistrationResponse({
      response,
      expectedChallenge,
      expectedOrigin: ORIGIN,
      expectedRPID: RP_ID,
    });

    if (!verification.verified) {
      return res.status(400).json({ error: 'WebAuthn cryptographic verification failed' });
    }

    const { credential } = verification.registrationInfo;

    // Use atomic $addToSet or conditional array check to prevent duplicate push race conditions
    const updateResult = await User.updateOne(
      { 
        _id: user._id, 
        'passkeys.credentialID': { $ne: credential.id } 
      },
      { 
        $push: {
          passkeys: {
            credentialID: credential.id,
            credentialPublicKey: Buffer.from(credential.publicKey),
            counter: credential.counter,
            transports: credential.transports || [],
            attestationType: 'none',
          }
        },
        $unset: { pendingWebauthnChallenge: "" }
      }
    );

    // If passkey already existed, ensure challenge is still cleared atomically
    if (updateResult.modifiedCount === 0) {
      await User.updateOne({ _id: user._id }, { $unset: { pendingWebauthnChallenge: "" } });
    }

    // Refresh user model instance for token generation
    const updatedUser = await User.findById(user._id);
    res.json({ success: true, token: signToken(updatedUser) });
  } catch (err) {
    console.error("Reg Finish Error:", err);
    res.status(400).json({ error: err.message });
  }
});

// 3. Login Start
router.post('/passkey/login/start', async (req, res) => {
  try {
    const { publicAddress } = req.body;
    if (!publicAddress) {
      return res.status(400).json({ error: 'Public address required' });
    }

    const user = await User.findOne({ publicAddress: publicAddress.toLowerCase() });

    if (!user || !user.passkeys?.length) {
      return res.status(404).json({ error: 'No passkeys found for this address' });
    }

    const options = generateAuthenticationOptions({
      rpID: RP_ID,
      allowCredentials: user.passkeys.map(cred => ({
        id: cred.credentialID,
        type: 'public-key',
        transports: cred.transports || [],
      })),
      userVerification: 'preferred',
    });
    
    const normalizedAddress = publicAddress.toLowerCase();

        // WITH THIS:
    await WebAuthnChallenge.findOneAndUpdate(
      { publicAddress: normalizedAddress },
      { challenge: options.challenge, createdAt: Date.now() },
      { upsert: true, new: true }
    );


    res.json(options);
  } catch (err) {
    console.error("Login Start Error:", err);
    res.status(500).json({ error: 'Internal server error during login start' });
  }
});

// 4. Login Finish
router.post('/passkey/login/finish', async (req, res) => {
  try {
    const { publicAddress, response } = req.body;
    if (!publicAddress || !response) {
      return res.status(400).json({ error: 'Missing login finish payload' });
    }

        // WITH THIS:
    const normalizedAddress = publicAddress.toLowerCase();
    const challengeRecord = await WebAuthnChallenge.findOneAndDelete({ publicAddress: normalizedAddress });
    const expectedChallenge = challengeRecord ? challengeRecord.challenge : null;

    if (!expectedChallenge) {
      return res.status(400).json({ error: 'No pending login session found or challenge expired' });
    }

    const user = await User.findOne({ publicAddress: normalizedAddress });
    if (!user) {
      return res.status(404).json({ error: 'User account not found' });
    }


    const credential = user.passkeys.find(c => c.credentialID === response.id);
    if (!credential) {
      return res.status(400).json({ error: 'Credential not recognized' });
    }

    const verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge,
      expectedOrigin: ORIGIN,
      expectedRPID: RP_ID,
      credential: {
        id: credential.credentialID,
        publicKey: credential.credentialPublicKey,
        counter: credential.counter,
        transports: credential.transports,
      },
    });

    if (!verification.verified) {
      return res.status(400).json({ error: 'Biometric verification failed' });
    }

    // Atomically update specific subdocument fields (counter and lastLogin) and clear challenge
    await User.updateOne(
      { _id: user._id, 'passkeys.credentialID': credential.credentialID },
      { 
        $set: { 
          'passkeys.$.counter': verification.authenticationInfo.newCounter,
          lastLogin: new Date()
        },
        $unset: { pendingWebauthnChallenge: "" }
      }
    );

    passkeySuccessCounter.inc();

    const updatedUser = await User.findById(user._id);
    res.json({ success: true, token: signToken(updatedUser) });
  } catch (err) {
    console.error("Login Finish Error:", err);
    res.status(400).json({ error: err.message });
  }
});

// 5. Import Recovery Phrase Route 
// Note: Handled securely via server-side derivation for account mapping. 
// For ultimate audit compliance, ensure the frontend client clears `secret` from memory immediately after submission.
router.post('/import', async (req, res) => {
  try {
    const { secret } = req.body;

    if (!secret || typeof secret !== 'string') {
      return res.status(400).json({ error: 'Secret recovery phrase is required' });
    }

    const trimmedSecret = secret.trim();
    if (trimmedSecret.split(/\s+/).length < 12) {
      return res.status(400).json({ error: 'Invalid phrase length. Minimum 12 words required.' });
    }

    const wallet = ethers.Wallet.fromPhrase(trimmedSecret);
    const publicAddress = wallet.address.toLowerCase();

    let user = await User.findOneAndUpdate(
      { publicAddress },
      { $setOnInsert: { publicAddress, balances: {} } },
      { upsert: true, new: true }
    );

    res.json({
      success: true,
      address: publicAddress,
      token: signToken(user)
    });

  } catch (err) {
    console.error("Import Error Audit Flag:", err.message);
    res.status(400).json({ error: 'Invalid recovery phrase format or cryptographic derivation failure' });
  }
});

module.exports = router;
