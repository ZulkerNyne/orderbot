# OrderBot

QR-code-based restaurant ordering system. Customers scan a table QR code, browse a visual menu, place orders, and the kitchen gets real-time alerts. Built for halal restaurants.

**Live:** [qrwaiter.app](https://qrwaiter.app)

## How It Works

1. **Scan** — Customer points their phone camera at the table QR code
2. **Order** — Browse the visual menu, tap items, pick sizes/flavors, add to cart
3. **Kitchen gets it** — Order appears instantly on the kitchen display with table number and special instructions

## Features

- **Visual menu** — Photo cards with categories, sizes, flavors, and prices
- **Smart upselling** — Suggests drinks and sides before checkout
- **Special instructions** — "No onion", "extra spicy" goes straight to the kitchen ticket
- **Call Server** — One-tap bell button: "Call Server", "Ask for Bill", "Need Water", "Need Help"
- **Real-time kitchen display** — WebSocket-powered, sound alerts, color-coded timers
- **Order tracking** — Customer keeps page open, sees live status (Received → Preparing → Ready)
- **Review collection** — Star rating + comment when order is marked ready, with Google Review redirect
- **Owner dashboard** — Manage menu, view orders, see reviews, generate QR codes
- **Multi-tenant** — One server, many restaurants, each with their own slug
- **Security** — bcrypt passwords, JWT auth, rate limiting, CSRF protection, input sanitization

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Backend | Node.js + Express |
| Real-time | WebSocket (ws) |
| Auth | JWT + bcrypt |
| Storage | JSON files (`/data`) |
| Images | Cloudflare R2 (optional, local fallback) |
| Payments | Stripe Checkout (optional) |
| QR Codes | `qrcode` library |
| Security | Helmet, CORS, express-rate-limit |

## Project Structure

```
orderbot/
├── src/
│   ├── server.js          # Main Express server + all API routes
│   ├── db.js              # JSON file database layer
│   └── services/
│       └── ai-agent.js    # Chat bot agent (optional)
├── public/
│   ├── landing.html       # SaaS landing page (qrwaiter.app)
│   ├── menu.html          # Visual menu (customer-facing)
│   ├── kitchen.html       # Kitchen display dashboard
│   ├── owner.html         # Restaurant owner dashboard
│   ├── admin.html         # Platform admin panel
│   └── index.html         # Chat bot interface (legacy)
├── scripts/
│   ├── load-haifa.js      # Seed script for Haifa Coffee & Books
│   └── backup.sh          # Daily data backup script
├── data/                  # Runtime JSON storage (gitignored)
│   ├── restaurants.json
│   ├── menus.json
│   ├── orders.json
│   ├── customers.json
│   ├── reviews.json
│   └── carts.json
├── .env.example
├── package.json
└── README.md
```

## Setup

### 1. Clone and install

```bash
git clone https://github.com/ZulkerNyne/orderbot.git
cd orderbot
npm install
```

### 2. Configure environment

```bash
cp .env.example .env
```

Edit `.env` with your values:

```env
PORT=3000
BASE_URL=https://your-domain.com
JWT_SECRET=your-random-secret-string
ADMIN_PASSWORD=your-admin-password
CORS_ORIGIN=https://your-domain.com
NODE_ENV=production
```

Optional (for image uploads):
```env
R2_ACCOUNT_ID=your_cloudflare_account_id
R2_ACCESS_KEY_ID=your_r2_access_key
R2_SECRET_ACCESS_KEY=your_r2_secret_key
R2_BUCKET_NAME=orderbot-images
R2_PUBLIC_URL=https://images.yourdomain.com
```

### 3. Start the server

```bash
# Development
npm start

# Production (with PM2)
pm2 start src/server.js --name qrwaiter
```

The app runs on `http://localhost:3000`.

## Setting Up a Restaurant

1. Go to `/admin` and log in with your admin password
2. Click **Add Restaurant** — fill in name, slug, owner password, kitchen PIN, number of tables
3. The restaurant is now live at `/menu/{slug}?table=1`
4. Go to `/owner/{slug}` to manage the menu, upload photos, view orders
5. Open `/kitchen/{slug}` on a tablet in the kitchen

### Loading a sample menu

```bash
ADMIN_PASSWORD=your-admin-password node scripts/load-haifa.js
```

## API Endpoints

### Public

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/restaurant/:slug` | Restaurant info |
| GET | `/api/menu/:slug` | Full menu with categories |
| GET | `/api/restaurant/:slug/upsells` | Suggested add-ons |
| POST | `/api/menu-order/:slug` | Place an order |
| POST | `/api/call-server/:slug` | Call server alert to kitchen |
| GET | `/api/reviews/:slug` | Get reviews |
| POST | `/api/reviews/:slug` | Submit a review |

### Kitchen (PIN + JWT)

| Method | Path | Description |
|--------|------|-------------|
| POST | `/api/kitchen/:slug/login` | Kitchen PIN login |
| GET | `/api/kitchen/:slug/orders` | Get active orders |
| POST | `/api/orders/:id/status` | Update order status |

### Owner (Password + JWT)

| Method | Path | Description |
|--------|------|-------------|
| POST | `/api/owner/login` | Owner login |
| GET | `/api/owner/:slug/stats` | Sales stats |
| PUT | `/api/owner/:slug/settings` | Update restaurant settings |
| PUT | `/api/owner/:slug/menu` | Update menu |
| POST | `/api/owner/:slug/upload` | Upload menu item image |

### Admin (Password + JWT)

| Method | Path | Description |
|--------|------|-------------|
| POST | `/api/admin/login` | Admin login |
| POST | `/api/admin/restaurants` | Create restaurant |
| GET | `/api/admin/restaurants` | List all restaurants |

## WebSocket

Connect to `/ws` with query parameters:

- `?restaurant={id}` — Kitchen: receives `new_order`, `status_update`, `call_server`, `human_handoff`
- `?order={id}` — Customer: receives `status_update` for their order

## Deployment

### DigitalOcean + Cloudflare Tunnel

1. Create a droplet (Ubuntu 24.04, $6/mo)
2. SSH in and clone the repo
3. `npm install && cp .env.example .env` and configure
4. `pm2 start src/server.js --name qrwaiter && pm2 save && pm2 startup`
5. Install Cloudflare Tunnel: `cloudflared tunnel create orderbot`
6. Point tunnel to `http://localhost:3000`
7. Set DNS CNAME for your domain to the tunnel

### Daily backups

```bash
chmod +x scripts/backup.sh
crontab -e
# Add: 0 3 * * * /root/orderbot/scripts/backup.sh
```

## Security

- Passwords hashed with bcrypt (auto-upgrades on first login)
- JWT tokens with 24h expiration
- Rate limiting: 10 auth attempts / 15min, 10 orders / min, 200 API calls / 15min
- Input sanitization (HTML entity encoding) on all public endpoints
- CSRF protection (Content-Type check on state-changing requests)
- Helmet security headers
- CORS lockdown via `CORS_ORIGIN` env var

## License

Proprietary. All rights reserved.
