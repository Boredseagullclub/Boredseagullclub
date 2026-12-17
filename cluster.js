const cluster = require('cluster');
const os = require('os');
const numCPUs = 2;
const BASE_PORT = 5001;

if (cluster.isPrimary) {
  console.log(`Primary Master ${process.pid} is running. Spawning ${numCPUs} instances on ports starting from ${BASE_PORT}...`);

  const workerPorts = {};

  for (let i = 0; i < numCPUs; i++) {
    const port = BASE_PORT + i;
    const worker = cluster.fork({ PORT: port });
    workerPorts[worker.id] = port;
  }

  cluster.on('exit', (worker, code, signal) => {
    const previousPort = workerPorts[worker.id] || BASE_PORT;
    console.log(`Worker ${worker.process.pid} died. Restarting on port ${previousPort}...`);
    
    const newWorker = cluster.fork({ PORT: previousPort });
    workerPorts[newWorker.id] = previousPort;
    delete workerPorts[worker.id];
  });
} else {
  const PORT = process.env.PORT;
  const app = require('./backend/app.js');
  
  if (typeof app.listen === 'function') {
    app.listen(PORT, () => {
      console.log(`Worker ${process.pid} listening on port ${PORT}`);
    });
  }
}
