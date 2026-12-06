# PsyQA 部署：GitHub Actions + SSH

目标：代码在 GitHub，构建在 GitHub Runner 完成，产物通过 SSH 推到服务器。  
**不需要服务器访问 GitHub，也不需要你电脑打包/上传。**

## 1. 服务器准备

先在服务器建目录并生成部署 key（不需要上传任何文件）：

```bash
mkdir -p ~/PsyQA/server/data ~/PsyQA/backups ~/PsyQA/logs ~/PsyQA/deploy/nginx
chmod 700 ~/.ssh
if [ ! -f ~/.ssh/psyqa_deploy ]; then
  ssh-keygen -t ed25519 -f ~/.ssh/psyqa_deploy -N "" -C "psyqa-github-actions"
fi
cat ~/.ssh/psyqa_deploy.pub >> ~/.ssh/authorized_keys
chmod 600 ~/.ssh/authorized_keys
cat ~/.ssh/psyqa_deploy.pub
```

把输出的公钥保存好；私钥 `~/.ssh/psyqa_deploy` 的内容填入 GitHub Secret `SSH_KEY`。

检查依赖：

```bash
command -v node npm pm2 nginx rsync git
node -v
pm2 -v
nginx -v
```

Node 建议 20 LTS，服务器为 Ubuntu 22.04。

首次部署成功后，`deploy/setup-server.sh` 也会出现在服务器的 `~/PsyQA/deploy/`，可重复执行做目录检查；不要依赖它完成首次 key 生成。

## 2. 服务器目录

建议：

```text
/home/pjh/PsyQA
  ├─ dist/                 # 后端构建产物
  ├─ client/build/         # 前端构建产物
  ├─ deploy/ecosystem.config.js
  ├─ server/data/          # SQLite 与运行时数据
  ├─ backups/
  ├─ logs/
  └─ .env                  # 只在服务器创建
```

## 3. GitHub Secrets

仓库 Settings → Secrets and variables → Actions：

| Secret | 值 |
|---|---|
| SSH_HOST | 219.224.3.97 |
| SSH_PORT | 22 |
| SSH_USER | pjh |
| SSH_KEY | 服务器 /home/pjh/.ssh/psyqa_deploy 私钥内容 |
| APP_DIR | /home/pjh/PsyQA |
| KNOWN_HOSTS | 可选，ssh-keyscan 结果，建议填 |

不要把密码写进 Secrets；用 deploy key。

## 4. 配置 .env

首次部署会先把 `deploy/.env.production.example` 上传到服务器，但会在一开始的 `.env` 检查处失败；这是预期行为。然后：

```bash
cd ~/PsyQA
cp deploy/.env.production.example .env
nano .env
```

至少填：

- AUTH_SECRET：openssl rand -base64 32
- CORS_ORIGIN：正式域名
- ZHIPU_API_KEY 或 Ollama 地址

保存后回到 GitHub Actions 重新运行 Deploy PsyQA。

## 5. 首次部署

在 GitHub Actions 里手动运行 “Deploy PsyQA”，或 push 到 main。

流程：

```text
checkout
→ npm ci
→ build:server + build:client
→ rsync dist / client/build / package files
→ 服务器 npm ci --omit=dev
→ pm2 startOrReload
→ /ready 健康检查
```

## 6. Nginx

```bash
sudo cp deploy/nginx/psyqa.conf /etc/nginx/sites-available/psyqa
sudo ln -sfn /etc/nginx/sites-available/psyqa /etc/nginx/sites-enabled/psyqa
sudo nginx -t && sudo systemctl reload nginx
```

把 server_name 改成你的域名，root 路径按实际 APP_DIR 调整。  
HTTPS 用：

```bash
sudo certbot --nginx -d your-domain.example
```

SSE 必须保持 proxy_buffering off，否则流式回答会卡。

## 7. 验证

```bash
curl -fsS http://127.0.0.1:3001/health
curl -fsS http://127.0.0.1:3001/ready
curl -fsS https://your-domain.example/
pm2 status
```

## 8. 为什么不走你电脑热点

- 构建：GitHub Runner
- 下载依赖：GitHub Runner
- 传包：GitHub Runner → 服务器
- 服务器只接收 SSH 入站连接

你的电脑最多只做 git push，不传 node_modules、不打包、不 scp。

## 9. 回滚

简单回滚：

```bash
pm2 logs psyqa-api --lines 100
git log --oneline -5
# 在 GitHub 上 revert 到上一提交，再手动触发 Deploy
```

需要严格版本回滚时，再引入 releases/ + current symlink；当前先不上，避免过度设计。

## 10. 失败兜底

- 服务器 22 端口被限制，GitHub Runner 连不进来：改用 Gitee 镜像或 OSS 中转；
- 服务器无法访问 npm registry：在 Runner 打包生产依赖后上传，或改用国内镜像；
- 服务器无法访问 GitHub：不影响本方案，因为服务器只接受 SSH。