// marketIndexer.js
const { Client } = require('xrpl');
const Redis = require('ioredis');
const fs = require('fs');
const path = require('path');
const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');

// 🔥 Safely load the real frontend registry without breaking React's export syntax
let DIRECT_NFT_OVERRIDES = {};
try {
    const registryPath = path.join(__dirname, '../src/components/nftRegistry.js');
    const fileContent = fs.readFileSync(registryPath, 'utf8');
    const cleanedCode = fileContent
        .replace(/\bexport\s+default\s+/g, 'const __defaultExport = ')
        .replace(/^\s*export\s*\{[^}]*\};?/gm, '')
        .replace(/\bexport\s+(const|let|var|function)\s+/g, '$1 ');
    const script = new Function(
        `${cleanedCode}\nreturn typeof DIRECT_NFT_OVERRIDES !== 'undefined' ? DIRECT_NFT_OVERRIDES : (typeof __defaultExport !== 'undefined' ? __defaultExport : {});`
    );
    DIRECT_NFT_OVERRIDES = script();
} catch (err) {
    console.error("Failed to load frontend nftRegistry.js:", err.message);
}

async function syncMarketPrices() {
    const client = new Client(process.env.XRPL_WS_URL || 'wss://s1.ripple.com');

    try {
        await client.connect();
        const nftIds = Object.keys(DIRECT_NFT_OVERRIDES || {});
        let newCache = {};

        for (let i = 0; i < nftIds.length; i++) {
            const id = nftIds[i];
            let minPrice = null;
            let hasBids = false;

            try {
                const sellRes = await client.request({ command: 'nft_sell_offers', nft_id: id });
                const sells = sellRes?.result?.offers || [];

                let min = Infinity;
                sells.forEach(o => {
                    if (typeof o.amount === 'string') {
                        const xrp = Number(o.amount) / 1000000;
                        if (xrp > 0 && xrp < min) min = xrp;
                    }
                });
                if (min !== Infinity) minPrice = min;

                const buyRes = await client.request({ command: 'nft_buy_offers', nft_id: id });
                if (buyRes?.result?.offers?.length > 0) hasBids = true;
            } catch (e) {
                // Ignore errors if NFT has no offers yet
            }

            newCache[id] = { id, price: minPrice, hasBids };
            await new Promise(r => setTimeout(r, 50)); // Prevent rate limiting
        }

        // 🔥 Save directly to Redis so the API can read it instantly
        await redis.set('seagull_market_prices', JSON.stringify(newCache));

    } catch (err) {
        console.error("Indexer Error:", err.message);
        throw err;
    } finally {
        if (client.isConnected()) await client.disconnect();
    }
}

module.exports = { syncMarketPrices };
