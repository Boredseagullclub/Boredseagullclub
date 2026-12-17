const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');

router.get('/cache/:nftId', async (req, res) => {
  try {
    const { nftId } = req.params;
    const db = mongoose.connection.db;
    // Fixed: changed from 'nft_cache' to 'nft_media_cache'
    const cachedAsset = await db.collection('nft_media_cache').findOne({ nftId });

    if (cachedAsset) {
      return res.json({ success: true, data: cachedAsset });
    }

    return res.status(404).json({ success: false, error: "Not cached" });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/cache/sync', async (req, res) => {
  try {
    const { nftId, imageUrl, metadata } = req.body;
    const db = mongoose.connection.db;

    // Fixed: changed from 'nft_cache' to 'nft_media_cache'
    await db.collection('nft_media_cache').updateOne(
      { nftId },
      { $set: { imageUrl, metadata, updatedAt: new Date() } },
      { upsert: true }
    );

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;

