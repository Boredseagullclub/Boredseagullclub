const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');

router.get('/cache/:nftId', async (req, res) => {
  try {
    const { nftId } = req.params;
    const db = mongoose.connection.db;
    const cachedAsset = await db.collection('nft_media_cache').findOne({ nftId });
    
    if (cachedAsset) {
      return res.json({ success: true, data: cachedAsset });
    }

    // Enterprise fallback: Return a clean dynamic subdomain URL on-the-fly instead of a 404
    const fallbackImageUrl = `https://${nftId}.ipfs.inbrowser.link`;

    return res.json({ 
      success: true, 
      data: { 
        nftId, 
        imageUrl: fallbackImageUrl, 
        isDynamicFallback: true 
      } 
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/cache/sync', async (req, res) => {
  try {
    const { nftId, imageUrl, metadata } = req.body;
    const db = mongoose.connection.db;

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
