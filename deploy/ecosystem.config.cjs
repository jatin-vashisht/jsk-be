/**
 * PM2 processes on the EC2 (deploy/README.md). Both read /opt/jsk-be/.env.
 *
 * t3.micro (1 GB, DEC-19): one process, the API with the background jobs inside (WORKER_ENABLED=true), its heap
 * capped so it never pushes the server into swap. Measured: about 185 MB, peak 247 MB.
 * On 2 GB or more, set JSK_SPLIT_WORKER=1 when starting PM2 to run the jobs as their own process instead.
 */
const split = process.env.JSK_SPLIT_WORKER === '1';

const apps = [
  {
    name: 'jsk-api',
    cwd: '/opt/jsk-be',
    script: 'dist/main.js',
    node_args: '--max-old-space-size=320',
    env: { NODE_ENV: 'production', WORKER_ENABLED: split ? 'false' : 'true' },
    max_memory_restart: '450M',
    time: true,
  },
];
if (split) {
  apps.push({
    name: 'jsk-worker',
    cwd: '/opt/jsk-be',
    script: 'dist/worker.js',
    node_args: '--max-old-space-size=256',
    env: { NODE_ENV: 'production' },
    max_memory_restart: '350M',
    time: true,
  });
}

module.exports = { apps };
