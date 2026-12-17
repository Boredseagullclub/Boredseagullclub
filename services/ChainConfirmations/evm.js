const { ethers } = require('ethers');

const CHAIN_IDS = {
  'XDC': 50,
  'FLR': 14,
  'FLARE': 14
};

const providers = {};

module.exports = async function confirmEvm(dep) {
    const rpcUrl = process.env[`${dep.chain}_RPC_URL`];
    const chainId = CHAIN_IDS[dep.chain?.toUpperCase()];

    if (!providers[dep.chain]) {
        // 🛡️ Enforce staticNetwork to prevent the background retry loop
        providers[dep.chain] = new ethers.JsonRpcProvider(rpcUrl, undefined, {
            staticNetwork: chainId ? ethers.Network.from(chainId) : undefined
        });
    }

    const provider = providers[dep.chain];

    try {
        const receipt = await provider.getTransactionReceipt(dep.txHash);
        if (!receipt) return { confirmed: false, confirmations: 0 };

        const confCount = await receipt.confirmations();

        return {
            confirmed: confCount >= 12 && receipt.status === 1,
            confirmations: confCount
        };
    } catch (err) {
        delete providers[dep.chain];
        return { confirmed: false, confirmations: 0 };
    }
};
