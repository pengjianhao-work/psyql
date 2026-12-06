module.exports = {
  apps: [
    {
      name: 'psyqa-api',
      script: './dist/server.js',
      cwd: process.env.PSYQA_APP_DIR || '/home/pjh/PsyQA',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_memory_restart: '900M',
      time: true,
      merge_logs: true,
      env_production: {
        NODE_ENV: 'production',
        PORT: '3001',
        // 当前尚未安装 Nginx，先由 Express 托管静态文件；装好 Nginx 后可改回 0
        PSYQA_SERVE_CLIENT: '1'
      }
    }
  ]
};