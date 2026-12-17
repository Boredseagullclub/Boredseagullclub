const axios = require('axios');
const { MongoClient } = require('mongodb');

const COLLECTION_REGISTRY = [
  { name: 'GENESIS', issuer: 'rftc7W745AzRikYjWDn669nCE4CNNttzcz', taxon: 23173, yieldAmount: 150, label: 'Genesis Tier' },
  { name: '2ND_EDITION', issuer: 'rnCVggVUH7F76JBKNEEASZB8QahfYzc6fT', taxon: 148407461, yieldAmount: 50, label: '2nd Edition' },
  { name: '3RD_EDITION', issuer: 'rKoREYA3cFXPbAUtfj1Y2duMMymuWpuNDE', taxon: 3, yieldAmount: 25, label: '3rd Edition' },
  { name: 'MANSIONS', issuer: 'rQrd9HrDAwq2ehHe9rNFLQMwoJ1G4puA55', taxon: 0, yieldAmount: 500, label: 'Seagullmansions' },
  { name: 'BUSINESS', issuer: 'rQrd9HrDAwq2ehHe9rNFLQMwoJ1G4puA55', taxon: 3, yieldAmount: 250, label: 'Commercial Business' },
  { name: 'APARTMENTS', issuer: 'rQrd9HrDAwq2ehHe9rNFLQMwoJ1G4puA55', taxon: 2, yieldAmount: 50, label: 'Luxury Apartment' },
  { name: 'HERON', issuer: 'rKoREYA3cFXPbAUtfj1Y2duMMymuWpuNDE', taxon: 1, yieldAmount: 1, label: 'Heron Asset' },
  { name: 'SEAGULLVERSE', issuer: 'rnCVggVUH7F76JBKNEEASZB8QahfYzc6fT', taxon: 2, yieldAmount: 10, label: 'Seagullverse Base' }
];

const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017';
const DB_NAME = 'boredseagullclub';

const runNftScraper = async () => {
  console.log("🦅 [Scraper] Connecting to MongoDB...");
  const client = new MongoClient(MONGO_URI);
  
  try {
    await client.connect();
    const db = client.db(DB_NAME);
    const collection = db.collection('enterprisetransactions');
    console.log("🦅 [Scraper] Connected. Fetching active collection NFTs...");

    // Deduplicate issuers so we only query each unique issuer account once per cycle
    const uniqueIssuers = [...new Set(COLLECTION_REGISTRY.map(c => c.issuer))];

    for (const issuerAddress of uniqueIssuers) {
      const collectionsForIssuer = COLLECTION_REGISTRY.filter(c => c.issuer === issuerAddress);
      console.log(`\n🔍 Querying account_nfts for issuer: ${issuerAddress}`);

      try {
        const response = await axios.post('https://xrplcluster.com', {
          method: 'account_nfts',
          params: [{
            account: issuerAddress,
            limit: 400
          }]
        }, { timeout: 15000 });

        const nfts = response.data?.result?.account_nfts || [];
        console.log(`📦 Found ${nfts.length} total NFTs on account ${issuerAddress}`);

        for (const col of collectionsForIssuer) {
          const matchingNfts = nfts.filter(nft => nft.NFTokenTaxon === col.taxon);
          let addedCount = 0;

          for (const nft of matchingNfts) {
            const tokenId = nft.NFTokenID;
            if (!tokenId) continue;

            // Use NFTokenID as the unique hash identifier to prevent duplicates
            const exists = await collection.findOne({ hash: tokenId });
            if (!exists) {
              await collection.insertOne({
                hash: tokenId,
                type: 'NFTokenMint',
                sender: issuerAddress,
                destination: nft.owner || issuerAddress,
                amount: col.yieldAmount || 0,
                currency: col.name,
                chain: 'XRPL',
                nftTokenId: tokenId,
                status: 'SUCCESS',
                timestamp: new Date(),
                rawPayload: nft
              });
              addedCount++;
            }
          }
          console.log(`✅ Collection [${col.name}] (Taxon: ${col.taxon}): Added ${addedCount} new records.`);
        }
      } catch (err) {
        console.error(`❌ Error fetching NFTs for issuer ${issuerAddress}:`, err.message);
      }
    }
  } catch (err) {
    console.error("💥 Fatal DB Error:", err);
  } finally {
    await client.close();
    console.log("\n🦅 NFT Collection scan complete. Sleeping...\n");
  }
};

runNftScraper();
setInterval(runNftScraper, 60000 * 5);
