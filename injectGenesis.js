const mongoose = require('mongoose');
const EnterpriseTransaction = require('./models/Transaction');

async function injectGenesisBlock() {
    await mongoose.connect("mongodb://localhost:27017/boredseagullclub");
    console.log("🗄️ Connected to DB. Injecting 2023 Genesis Transaction...");

    const genesisTx = {
        chain: 'STELLAR',
        hash: 'GENESIS-46420357-OVERRIDE', // Custom hash to prevent duplicates
        ledgerIndex: 46420357,
        type: 'payment',
        status: 'SUCCESS',
        timestamp: new Date('2023-05-23T19:42:28.000Z'),
        sender: 'GBC2VA3YMAIVB3A77VNRPKMQI3RAPDUDDP7JI2PE426MGKDDJFPRVWP7',
        destination: 'GD2V...G44I', // <--- REPLACE WITH FULL DISTRIBUTOR G-ADDRESS
        amount: '589000000000',
        currency: 'SeagullCash',
        issuer: 'GBC2VA3YMAIVB3A77VNRPKMQI3RAPDUDDP7JI2PE426MGKDDJFPRVWP7',
        nftTokenId: null,
        uri: 'seagull-xlm.xyz',
        memos: [{ type: 'text', data: 'seagull-xlm.xyz' }],
        rawPayload: { manual_injection: true, note: '2023 Genesis Block' }
    };

    await EnterpriseTransaction.updateOne(
        { hash: genesisTx.hash },
        { $set: genesisTx },
        { upsert: true }
    );

    console.log("✅ Genesis Block injected successfully!");
    process.exit(0);
}

injectGenesisBlock();
