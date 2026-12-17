const { Server } = require('socket.io');
const { createAdapter } = require('@socket.io/redis-adapter');
const { createClient } = require('redis');
const jwt = require('jsonwebtoken');
const logger = require('./logger');

let io;

/**
 * Initialize secure Socket.IO server with JWT auth, Redis multi-core adapter, & state recovery
 * @param {http.Server} server - The HTTP/HTTPS server to attach Socket.IO to
 * @returns {Server} The initialized io instance
 */
const initSocket = async (server) => {
  io = new Server(server, {
    cors: {
      origin: process.env.FRONTEND_URL || 'http://localhost:3000',
      methods: ['GET', 'POST'],
    },
    connectionStateRecovery: {
      maxDisconnectionDuration: 2 * 60 * 1000, // 2 minutes
    },
  });

  // ⚡ CRITICAL FOR PM2 CLUSTER MODE: Bind Redis Pub/Sub Adapter if configured
  if (process.env.REDIS_URL) {
    try {
      console.log("🔌 Attempting to connect to Redis at:", process.env.REDIS_URL);
      const pubClient = createClient({ url: process.env.REDIS_URL });
      const subClient = pubClient.duplicate();

      await Promise.all([pubClient.connect(), subClient.connect()]);
      io.adapter(createAdapter(pubClient, subClient));

      console.log("🔥 SUCCESS: REDIS SOCKET ADAPTER CONNECTED!");
      logger.info({ module: 'Socket', event: 'redis_adapter_initialized' });
    } catch (err) {
      console.error("❌ REDIS ADAPTER CONNECTION FAILED:", err.message);
      logger.error({ module: 'Socket', event: 'redis_adapter_failed', error: err.message });
    }
  } else {
    console.log("⚠️ WARNING: REDIS_URL is not set in environment variables!");
  }

  // ────────────────────────────────────────────────
  // 1. Connection Middleware - Hybrid Gatekeeper
  // ────────────────────────────────────────────────
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token;

    // 🚀 NEW: Allow unauthenticated connections as "Guests" for the Public Explorer Feed
    if (!token) {
      socket.isGuest = true;
      return next(); 
    }

    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      socket.userData = decoded;
      socket.token = token;
      socket.isGuest = false;
      next();
    } catch (err) {
      logger.warn({ module: 'Socket', event: 'handshake_failed', reason: err.message });
      return next(new Error('Invalid or expired token'));
    }
  });

  // ────────────────────────────────────────────────
  // 2. On connection: auto-join user's private room & Explorer feeds
  // ────────────────────────────────────────────────
  io.on('connection', (socket) => {
    
    // --- PRIVATE USER LOGIC ---
    if (!socket.isGuest && socket.userData?.userId) {
      const userId = String(socket.userData.userId);
      socket.join(userId); // Join secure private room

      logger.info({
        module: 'Socket',
        event: 'secure_connect',
        userId,
        socketId: socket.id,
        workerId: process.pid,
      });

      // Refresh auth handler
      socket.on('refresh_auth', (newToken) => {
        try {
          if (!newToken) throw new Error('no token provided');
          const decoded = jwt.verify(newToken, process.env.JWT_SECRET);

          if (String(decoded.userId) !== userId) throw new Error('user mismatch');
          if (decoded.iat <= socket.userData.iat) throw new Error('replayed or older token');
          if (decoded.exp * 1000 < Date.now()) throw new Error('token already expired');

          socket.userData = decoded;
          socket.token = newToken;

          logger.debug({ module: 'Socket', event: 'token_refreshed', userId, newIat: decoded.iat });
        } catch (err) {
          logger.warn({ module: 'Socket', event: 'refresh_failed', userId, reason: err.message });
          socket.disconnect(true);
        }
      });
    } else {
      logger.info({ module: 'Socket', event: 'guest_connect', socketId: socket.id, workerId: process.pid });
    }

    // --- 🚀 PUBLIC EXPLORER LOGIC ---
    // Anyone (Guests or Auth'd Users) can subscribe to the global ledger feeds
    socket.join('feed_ALL'); // Default global room
    
    socket.on('subscribe_feed', (filter) => {
      const safeFilter = String(filter).replace(/[^a-zA-Z0-9_-]/g, ''); // Sanitize input
      socket.join(`feed_${safeFilter}`); 
      logger.debug({ module: 'Socket', event: 'feed_subscribed', filter: safeFilter, socketId: socket.id });
    });

    // ────────────────────────────────────────────────
    // 3. Packet-level middleware - Re-verify incoming packets
    // ────────────────────────────────────────────────
    socket.use(([event, ...args], next) => {
      // 🚀 Allow guests to use public read-only events
      const publicEvents = ['subscribe_feed'];
      if (publicEvents.includes(event)) {
        return next();
      }

      // If a guest tries to send a private event (like refresh_auth), block them
      if (socket.isGuest) {
        return next(new Error('Unauthorized: Guests cannot mutate private state'));
      }

      try {
        jwt.verify(socket.token, process.env.JWT_SECRET);
        next();
      } catch (err) {
        logger.warn({ module: 'Socket', event: 'token_expired_mid_session', eventName: event });
        socket.disconnect(true);
      }
    });

    socket.on('disconnect', (reason) => {
      logger.debug({ module: 'Socket', event: 'disconnect', isGuest: socket.isGuest, reason });
    });
  });

  return io;
};

/**
 * Notify a specific user (private room) across cluster workers safely
 * @param {string|number} userId
 * @param {string} event
 * @param {any} data
 */
const notifyUser = async (userId, event, data) => {
  if (!io) {
    logger.warn({ module: 'Socket', event: 'notify_failed_io_not_ready' });
    return;
  }

  const room = String(userId);

  try {
    const socketsInRoom = await io.in(room).fetchSockets();

    if (socketsInRoom.length > 0) {
      io.to(room).emit(event, data);
      logger.debug({ module: 'Socket', event: 'notify_sent', userId, eventName: event, reachCount: socketsInRoom.length });
    } else {
      logger.debug({ module: 'Socket', event: 'skip_notify_no_client', userId, eventName: event });
    }
  } catch (err) {
    logger.error({ module: 'Socket', event: 'notify_error', userId, error: err.message });
  }
};

/**
 * 🚀 NEW: Broadcast a global transaction to all connected Explorer UI clients safely
 * @param {Object} txData - The formatted transaction payload
 */
const broadcastGlobalTx = (txData) => {
  if (!io) return;
  try {
    io.to('feed_ALL').emit('new_transaction', txData);
    // You could also emit to specific chain rooms if you want:
    // io.to(`feed_${txData.chain}`).emit('new_transaction', txData);
    logger.debug({ module: 'Socket', event: 'global_tx_broadcast', hash: txData.hash });
  } catch (err) {
    logger.error({ module: 'Socket', event: 'global_tx_broadcast_error', error: err.message });
  }
};

const getIo = () => io;

module.exports = { initSocket, notifyUser, broadcastGlobalTx, getIo };
