const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const backupDir = path.join('/var/www/seagull-assets/gif-backups');
if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });

const registryPath = '/root/Boredseagullclub/src/components/nftRegistry.js';

function backupFromRegistry() {
    if (!fs.existsSync(registryPath)) {
        console.error("Could not find nftRegistry.js");
        return;
    }

    const content = fs.readFileSync(registryPath, 'utf8');
    
    // Regex to match the IPFS paths/hashes inside the file
    const regex = /https:\/\/seagull-xlm\.xyz\/ipfs\/([^"'\s]+)/g;
    let match;
    const ipfsTargets = new Set();

    while ((match = regex.exec(content)) !== null) {
        ipfsTargets.add(match[1]);
    }

    console.log(`Found ${ipfsTargets.size} unique asset targets in nftRegistry.js`);

    for (let target of ipfsTargets) {
        const safeName = target.replace(/[^a-zA-Z0-9]/g, '_');
        const outputGif = path.join(backupDir, `${safeName}.gif`);
        if (fs.existsSync(outputGif)) continue;

        const tempInput = path.join(backupDir, `${safeName}_temp`);
        try {
            console.log(`Backing up asset target: ${target}`);
            execSync(`curl -sL http://127.0.0.1:8080/ipfs/${target} -o ${tempInput}`);
            
            const stats = fs.statSync(tempInput);
            if (stats.size < 100) throw new Error("Invalid payload size");

            execSync(`ffprobe -v error ${tempInput}`);
            execSync(`ffmpeg -y -i ${tempInput} -vf "fps=15,scale=320:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse" ${outputGif}`);
            
            fs.unlinkSync(tempInput);
            console.log(`SUCCESS: Saved ${outputGif}`);
        } catch (e) {
            if (fs.existsSync(tempInput)) fs.unlinkSync(tempInput);
            console.log(`Skipped/Failed for ${target}`);
        }
    }
}

backupFromRegistry();
