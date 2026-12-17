const mongoose = require('mongoose');

async function seedDatabase() {
  // Read and parse the registry file dynamically or read overrides directly to stay 100% CommonJS
  const fs = require('fs');
  const registryContent = fs.readFileSync('./src/components/nftRegistry.js', 'utf8');
  
  // Extract the object data safely without requiring an ES module import
  const startIndex = registryContent.indexOf('{');
  const endIndex = registryContent.lastIndexOf('}');
  const cleanJsonStr = registryContent.substring(startIndex, endIndex + 1)
    .replace(/(\w+):/g, '"$1":')
    .replace(/'/g, '"')
    .replace(/,\s*}/g, '}');
    
  const DIRECT_NFT_OVERRIDES = eval('(' + registryContent.substring(startIndex, endIndex + 1) + ')');

  await mongoose.connect(process.env.MONGO_URI || 'mongodb://localhost:27017/seagull_db');
  const db = mongoose.connection.db;
  const collection = db.collection('nft_media_cache');

  const entries = Object.entries(DIRECT_NFT_OVERRIDES);
  console.log(`🚀 Starting institutional cache seeding for ${entries.length} assets...`);

  for (const [nftId, data] of entries) {
    if (!data.image) continue;
    
    let imageUrl = data.image;
    if (imageUrl.startsWith('ipfs://')) {
      imageUrl = `https://seagull-xlm.xyz/ipfs/${imageUrl.replace('ipfs://', '')}`;
    }

    await collection.updateOne(
      { nftId },
      { 
        $set: { 
          nftId, 
          imageUrl, 
          metadata: { name: data.name }, 
          updatedAt: new Date() 
        } 
      },
      { upsert: true }
    );
  }

  console.log('✨ Institutional cache seeding complete!');
  process.exit(0);
}

seedDatabase().catch(err => {
  console.error('Seeding failed:', err);
  process.exit(1);
});
