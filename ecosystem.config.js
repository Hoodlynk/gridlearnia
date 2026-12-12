// pm2 process config for the DigitalOcean droplet.
// One instance only: login throttles live in memory (see docs/AUTH_SECURITY.md).
module.exports = {
  apps: [
    {
      name: 'gridlearnia-api',
      script: 'dist/main.js',
      cwd: __dirname,
      instances: 1,
      exec_mode: 'fork',
      max_memory_restart: '700M',
      kill_timeout: 10000,
      env: {
        NODE_ENV: 'production',
      },
    },
  ],
};
