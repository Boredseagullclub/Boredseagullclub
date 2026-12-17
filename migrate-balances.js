const mongoose = require('mongoose');

// Connect to your MongoDB instance (update connection string if needed)
const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/SeagullNet';

async function runMigration() {
    try {
        console.log("🔌 Connecting to MongoDB...");
        await mongoose.connect(MONGO_URI);
        
        const db = mongoose.connection.useDb('SeagullNet');
        const cols = [
            'xdc_holders', 
            'flare_holders', 
            'hedera_sgcsh_holders', 
            'stellar_sgcsh_holders', 
            'xrpl_sgc_holders', 
            'xrpl_sgcsh_holders'
        ];

        for (const col of cols) {
            console.log(`🔄 Migrating collection: ${col}...`);
            const result = await db.collection(col).updateMany(
                { balance: { $type: "string" } },
                [{ $set: { balance: { $toDouble: "$balance" } } }]
            );
            console.log(`✅ Updated ${result.modifiedCount} documents in ${col}`);
            
            // Create an index on the newly numeric balance field for instant sorting & ranking
            await db.collection(col).createIndex({ balance: -1 });
            console.log(`⚡ Index created on { balance: -1 } for ${col}`);
        }

        console.log("🎉 Migration and indexing complete!");
        process.exit(0);
    } catch (err) {
        console.error("❌ Migration failed:", err);
        process.exit(1);
    }
}

runMigration();
