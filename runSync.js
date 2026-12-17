 require('dotenv').config();
const mongoose = require('mongoose');
const { triggerGlobalEcosystemSync } = require('./backend/services/HolderIndexer');

async function run() {
    await mongoose.connect(process.env.MONGO_URI);
    console.log("Connected to DB, running sync...");
    await triggerGlobalEcosystemSync();
    process.exit(0);
}
run();

