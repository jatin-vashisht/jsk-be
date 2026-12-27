/**
 * PM2 processes on the EC2 (deploy/README.md). The API serves HTTP on 127.0.0.1:4000 behind nginx; the worker runs
 * the background jobs (notifications, emails, daily scans). Both read /opt/jsk-be/.env.
 */
module.exports = {
  apps: [
    {
      name: 'jsk-api',
      cwd: '/opt/jsk-be',
      script: 'dist/main.js',
      env: { NODE_ENV: 'production', WORKER_ENABLED: 'false' },
      max_memory_restart: '600M',
      time: true,
    },
    {
      name: 'jsk-worker',
      cwd: '/opt/jsk-be',
      script: 'dist/worker.js',
      env: { NODE_ENV: 'production' },
      max_memory_restart: '500M',
      time: true,
    },
  ],
};
