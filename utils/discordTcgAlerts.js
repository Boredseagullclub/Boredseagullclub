const WEBHOOK_URL = process.env.DISCORD_TCG_WEBHOOK_URL;
const SITE_URL = 'https://seagull-xlm.xyz';

async function sendTcgDiscordAlert({ type, listing, amount, currency = 'SGH', buyerWallet = '', txHash = '' }) {
  const url = process.env.DISCORD_TCG_WEBHOOK_URL || WEBHOOK_URL;
  if (!url || !listing) return;

  try {
    const id = String(listing._id || listing.listingId || '');
    const title = listing.title || listing.cardName || 'TCG Card';
    const cardUrl = `${SITE_URL}/tcg/card/${id}?v=${Date.now().toString(36)}`;
    const imageUrl = `${SITE_URL}/api/tcg/listings/${id}/image`;
    const formattedAmt = Number(amount || 0).toLocaleString();
    const shortWallet = buyerWallet ? `${buyerWallet.slice(0, 6)}...${buyerWallet.slice(-4)}` : 'Escrow Buyer';

    const isSale = type === 'SALE';
    const embed = {
      title: isSale ? `💰 CARD SOLD — ${title}` : `🔥 NEW HIGH BID — ${title}`,
      url: cardUrl,
      color: isSale ? 0x22c55e : 0xf59e0b,
      fields: [
        { name: isSale ? 'Sale Price' : 'Highest Bid', value: `**${formattedAmt} ${currency}**`, inline: true },
        { name: 'Game / Rarity', value: `${listing.game || 'TCG'} • ${listing.rarity || 'Card'}`, inline: true },
        { name: isSale ? 'Buyer' : 'High Bidder', value: `\`${shortWallet}\``, inline: true }
      ],
      image: { url: imageUrl },
      footer: { text: 'Seagull TCG Exchange • Escrow Protected' },
      timestamp: new Date().toISOString()
    };

    if (txHash) {
      embed.fields.push({ name: 'XRPL Tx', value: `[View on Ledger](https://livenet.xrpl.org/transactions/${txHash})`, inline: false });
    }

    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'Seagull TCG Bot',
        embeds: [embed]
      })
    });
  } catch (err) {
    console.error('⚠️ Discord TCG webhook error:', err.message);
  }
}

module.exports = { sendTcgDiscordAlert };
