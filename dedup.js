require('dotenv').config();
const mongoose = require('mongoose');

async function fixDuplicates() {
    await mongoose.connect(process.env.MONGO_URI, { dbName: 'boredseagullclub' });
    const db = mongoose.connection.db;
    const txCol = db.collection('enterprisetransactions');

    console.log("🔍 Scanning for duplicate transaction hashes...");
    
    const duplicates = await txCol.aggregate([
        {
            $group: {
                _id: { hash: "$hash", currency: "$currency", amount: "$amount", sender: "$sender", destination: "$destination" },
                dups: { $push: "$_id" },
                count: { $sum: 1 }
            }
        },
        { $match: { count: { $gt: 1 } } }
    ]).toArray();

    console.log(`🧹 Found ${duplicates.length} sets of duplicate transactions. Cleaning...`);

    let removedCount = 0;
    for (const group of duplicates) {
        group.dups.shift(); // Keep the first document, queue the rest for deletion
        const result = await txCol.deleteMany({ _id: { $in: group.dups } });
        removedCount += result.deletedCount;
    }

    console.log(`✅ Successfully removed ${removedCount} duplicate records.`);

    // Drop old holder collections so they force clean state
    await db.collection('xrpl_sgc_holders').drop().catch(() => {});
    await db.collection('xrpl_sgcsh_holders').drop().catch(() => {});
    await db.collection('stellar_sgcsh_holders').drop().catch(() => {});
    await db.collection('hedera_sgcsh_holders').drop().catch(() => {});
    console.log("🗑️ Dropped stale holder collections.");

    process.exit(0);
}

fixDuplicates().catch(err => {
    console.error("❌ Dedup script failed:", err);
    process.exit(1);
});
