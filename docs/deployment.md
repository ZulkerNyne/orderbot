# Deployment Guide

How to deploy OrderBot to a DigitalOcean droplet with Cloudflare Tunnel.

## Server Requirements

- Ubuntu 24.04 (or any Linux with Node.js 20+)
- 1 vCPU, 1 GB RAM minimum ($6/mo on DigitalOcean)
- Domain name (configured on Cloudflare)

## Step 1: Set Up the Droplet

1. Create a DigitalOcean droplet:
   - Ubuntu 24.04
   - Basic plan, $6/mo (1 vCPU, 1 GB RAM, 25 GB SSD)
   - Choose a region close to your customers
   - Add your SSH key

2. SSH into the droplet:
   ```bash
   ssh root@your-server-ip
   ```

3. Install Node.js 20:
   ```bash
   curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
   apt-get install -y nodejs
   ```

4. Install PM2:
   ```bash
   npm install -g pm2
   ```

## Step 2: Deploy the Code

```bash
cd ~
git clone https://github.com/ZulkerNyne/orderbot.git
cd orderbot
npm install
```

## Step 3: Configure Environment

```bash
cp .env.example .env
nano .env
```

Set these values:
```env
PORT=3000
BASE_URL=https://qrwaiter.app
JWT_SECRET=your-random-64-char-string
ADMIN_PASSWORD=your-secure-admin-password
CORS_ORIGIN=https://qrwaiter.app
NODE_ENV=production
```

## Step 4: Start with PM2

```bash
pm2 start src/server.js --name qrwaiter
pm2 save
pm2 startup
```

This ensures the app restarts on server reboot.

## Step 5: Set Up Cloudflare Tunnel

1. Install cloudflared:
   ```bash
   curl -L https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64.deb -o cloudflared.deb
   dpkg -i cloudflared.deb
   ```

2. Authenticate:
   ```bash
   cloudflared tunnel login
   ```

3. Create a tunnel:
   ```bash
   cloudflared tunnel create orderbot
   ```

4. Configure the tunnel (`~/.cloudflared/config.yml`):
   ```yaml
   tunnel: your-tunnel-id
   credentials-file: /root/.cloudflared/your-tunnel-id.json

   ingress:
     - hostname: qrwaiter.app
       service: http://localhost:3000
     - hostname: "*.qrwaiter.app"
       service: http://localhost:3000
     - service: http_status:404
   ```

5. Create DNS records:
   ```bash
   cloudflared tunnel route dns orderbot qrwaiter.app
   ```

6. Run the tunnel as a service:
   ```bash
   cloudflared service install
   systemctl start cloudflared
   systemctl enable cloudflared
   ```

## Step 6: Set Up Backups

```bash
chmod +x ~/orderbot/scripts/backup.sh
crontab -e
```

Add this line for daily 3 AM backups:
```
0 3 * * * /root/orderbot/scripts/backup.sh
```

Backups are stored in `~/orderbot/backups/` with 30-day retention.

## Updating

When you push new code to GitHub:

```bash
cd ~/orderbot
git pull
npm install    # only if package.json changed
pm2 restart qrwaiter
```

## Monitoring

```bash
pm2 status           # Check if the app is running
pm2 logs qrwaiter    # View logs
pm2 monit            # Real-time CPU/memory monitor
```

## Costs

| Service | Monthly Cost |
|---------|-------------|
| DigitalOcean droplet | $6 |
| Cloudflare (free plan) | $0 |
| Domain (qrwaiter.app) | ~$0.68/mo ($8.20/yr) |
| **Total** | **~$7/mo** |
