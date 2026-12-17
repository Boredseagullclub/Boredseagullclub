const path = require('path');
const mongoose = require('mongoose');

const Deposit = require(path.join(__dirname, 'models/Deposit'));
const User = require(path.join(__dirname, 'models/User'));
const logger = require(path.join(__dirname, 'utils/logger'));

async function unlockStuckDeposits() {
  const FIVE_MINUTES_AGO = new Date(Date.now() - 5 * 60 * 1000);
  try {
    await Deposit.updateMany(
      {
        status: { $in: ['DETECTED', 'CONFIRMED'] },
        processing: true,
        processingStartedAt: { $lt: FIVE_MINUTES_AGO }
      },
      {
        $set: { processing: false },$inc: { retryCount: 1 }
      }
    );
  } catch (err) {
    logger.error({ module: 'Creditor', event: 'cleanup_error', error: err.message });
  }
}

async function creditDeposits() {
  logger.info({ module: 'Creditor', event: 'start' });

  setInterval(unlockStuckDeposits, 5 * 60 * 1000);

  while (true) {
    try {
      const deposit = await Deposit.findOne({
        $or: [
          { status: 'CONFIRMED', chain: { $in: ['XDC', 'FLR'] } },
          { status: 'DETECTED', chain: { $in: ['XRP', 'XLM', 'HBAR', 'XRPL'] } }
        ],
        processing: { $ne: true }
      });

      if (!deposit) {
        await new Promise(r => setTimeout(r, 2000));
        continue;
      }

      const session = await mongoose.startSession();

      try {
        await session.withTransaction(async () => {
          const lockedDeposit = await Deposit.findOneAndUpdate(
            {
              _id: deposit._id,
              status: deposit.status,
              processing: { $ne: true }
            },
            {
              $set: {
                processing: true,
                processingStartedAt: new Date()
              }
            },
            { session, new: true }
          );

          if (!lockedDeposit) return;

          const userUpdate = await User.updateOne(
            { _id: lockedDeposit.userId },
            {
              $inc: { [`balances.${lockedDeposit.token}`]: lockedDeposit.amount },
              $set: { lastBalanceUpdate: new Date() }
            },
            { session }
          );

          if (userUpdate.matchedCount === 0) {
            throw new Error(`User ${lockedDeposit.userId} not found for deposit ${lockedDeposit._id}`);
          }

          await Deposit.updateOne(
            { _id: lockedDeposit._id },
            {
              $set: {
                status: 'CREDITED',
                processing: false,
                creditedAt: new Date()
              }
            },
            { session }
          );
        });

        logger.info({
          module: 'Creditor',
          event: 'credit_success',
          userId: deposit.userId,
          amount: deposit.amount.toString(),
          token: deposit.token,
          txHash: deposit.txHash,
          chain: deposit.chain
        });

      } catch (err) {
        logger.error({
          module: 'Creditor',
          event: 'credit_failed',
          depositId: deposit._id,
          error: err.message
        });

        try {
          await Deposit.updateOne(
            { _id: deposit._id },
            { $set: { processing: false, errorMessage: err.message } }
          );
        } catch (resetErr) {}
      } finally {
        session.endSession();
      }
    } catch (loopErr) {
      logger.error({ module: 'Creditor', event: 'loop_fatal', error: loopErr.message });
      await new Promise(r => setTimeout(r, 5000));
    }
  }
}

// Ensure direct execution starts the worker and traps any unhandled slips
if (require.main === module) {
  const mongoUri = process.env.MONGO_URI || "mongodb://localhost:27017/boredseagullclub";
  mongoose.connect(mongoUri)
    .then(() => {
      logger.info({ module: 'Creditor', event: 'db_connected' });
      creditDeposits();
    })
    .catch(err => {
      logger.fatal({ module: 'Creditor', event: 'db_connection_failed', error: err.message });
      process.exit(1);
    });
}

module.exports = creditDeposits;
