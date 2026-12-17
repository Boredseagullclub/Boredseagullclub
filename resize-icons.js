const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const inputDir = '/var/www/seagull-assets/icons';
const outputDir = '/root/Boredseagullclub/dist/icons';

if (!fs.existsSync(outputDir)){
    fs.mkdirSync(outputDir, { recursive: true });
}

fs.readdirSync(inputDir).forEach(async (file) => {
    if (file.match(/\.(png|jpg|jpeg|webp)$/i)) {
        try {
            await sharp(path.join(inputDir, file))
                .resize(600, 600, {
                    fit: 'contain',
                    background: { r: 0, g: 0, b: 0, alpha: 0 }
                })
                .toFile(path.join(outputDir, file));
            console.log(`Resized to 600x600: ${file}`);
        } catch (err) {
            console.error(`Failed to resize ${file}:`, err.message);
        }
    }
});
