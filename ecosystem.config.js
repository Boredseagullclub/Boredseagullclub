module.exports = {
  apps: [
    {
      name: 'seagull-api-master',
      script: './cluster.js',
      instances: 1,
      exec_mode: 'fork',
      env: {
        NODE_ENV: 'production',
        PORT: 5000
      },
    },
    {
      name: 'seagull-cluster-worker',
      script: './backend/app.js', 
      instances: 2, // Or however many cluster forks you want
      exec_mode: 'cluster',
      env: {
        NODE_ENV: 'production',
      },
    },
    {
      name: 'seagull-worker',
      script: './backend/worker.js',
      node_args: '--max-old-space-size=8192',
      instances: 1,
      exec_mode: 'fork',
      env: {
        NODE_ENV: 'production',
      },
    },
  ],
};
