# Architecture

## System Overview

```
Customer Phone                Kitchen Tablet              Owner Browser
     │                             │                           │
     │  scan QR                    │                           │
     ▼                             │                           │
┌──────────┐                       │                           │
│ menu.html │──── WebSocket ───────┤                           │
│ (order +  │     (tracking)       │                           │
│  review)  │                      │                           │
└────┬──────┘                      │                           │
     │ POST /api/menu-order        │                           │
     ▼                             ▼                           ▼
┌─────────────────────────────────────────────────────────────────┐
│                     Express Server (server.js)                   │
│                                                                  │
│  Routes:                                                         │
│  ├── /api/menu-order/:slug      → create order                  │
│  ├── /api/call-server/:slug     → alert kitchen                 │
│  ├── /api/restaurant/:slug      → restaurant info               │
│  ├── /api/menu/:slug            → menu data                     │
│  ├── /api/reviews/:slug         → submit/get reviews            │
│  ├── /api/owner/*               → owner dashboard API           │
│  ├── /api/kitchen/*             → kitchen API                   │
│  ├── /api/admin/*               → admin API                     │
│  └── /api/restaurant/:slug/upsells → upsell suggestions        │
│                                                                  │
│  WebSocket Server (/ws):                                        │
│  ├── ?restaurant={id}  → kitchen receives orders + alerts       │
│  └── ?order={id}       → customer receives status updates       │
│                                                                  │
│  Auth: JWT tokens (24h), bcrypt passwords, kitchen PINs         │
│  Security: Helmet, CORS, rate limiting, CSRF, sanitization      │
└──────────────────────┬──────────────────────────────────────────┘
                       │
                       ▼
              ┌─────────────────┐
              │  JSON File Store │
              │  /data/          │
              │  ├── restaurants │
              │  ├── menus       │
              │  ├── orders      │
              │  ├── customers   │
              │  ├── reviews     │
              │  └── carts       │
              └─────────────────┘
```

## Data Flow: Placing an Order

1. Customer scans QR → opens `/menu/{slug}?table=3`
2. `menu.html` fetches `GET /api/restaurant/{slug}` and `GET /api/menu/{slug}`
3. Customer adds items to cart (client-side state)
4. At checkout: enters name, picks order type, payment method
5. Upsell section loads from `GET /api/restaurant/{slug}/upsells`
6. Customer confirms → `POST /api/menu-order/{slug}` with cart + customer info
7. Server saves order to `data/orders.json`, saves customer to `data/customers.json`
8. Server broadcasts `new_order` via WebSocket to all kitchen connections for that restaurant
9. Kitchen tablet plays alert sound, shows the order ticket
10. Customer page connects WebSocket with `?order={id}` for live tracking

## Data Flow: Order Status Updates

1. Kitchen staff taps "Mark Preparing" → `POST /api/orders/{id}/status` with `{status: "preparing"}`
2. Server updates order in `data/orders.json`
3. Server broadcasts `status_update` to:
   - Kitchen WebSocket connections (other kitchen screens)
   - Customer WebSocket connection for that order
4. Customer sees status change on their tracking page
5. When marked "Ready":
   - Customer sees "Your order is ready!" with pickup instructions
   - Review prompt appears with star rating

## Data Flow: Call Server

1. Customer taps bell button → modal with 4 options
2. Customer picks option → `POST /api/call-server/{slug}` with `{tableNumber, request}`
3. Server broadcasts `call_server` via WebSocket to kitchen
4. Kitchen shows toast: "Table 3: Ask for Bill" with sound alert

## Multi-Tenancy

Each restaurant is identified by a `slug` (URL-friendly string). All data is namespaced:
- Menu items have `restaurantId` matching the restaurant's `id`
- Orders have `restaurantId`
- WebSocket connections are grouped by restaurant

## File Storage

JSON files in `/data/` (gitignored, backed up daily):
- `restaurants.json` — restaurant configs, passwords (hashed), settings
- `menus.json` — all menu items for all restaurants, with categories
- `orders.json` — all orders with status history
- `customers.json` — customer names, phones, order history
- `reviews.json` — star ratings and comments
- `carts.json` — active carts (usually empty, cart is client-side)

## Security Layers

| Layer | Protection |
|-------|-----------|
| Passwords | bcrypt hash (auto-upgrade on first login) |
| Sessions | JWT tokens, 24h expiry |
| Kitchen | PIN-based auth, JWT after verification |
| Rate limiting | 10 auth/15min, 10 orders/min, 200 API/15min |
| Input | HTML entity encoding on all public inputs |
| CSRF | Content-Type: application/json required on mutations |
| Headers | Helmet (X-Frame-Options, CSP, etc.) |
| CORS | Locked to CORS_ORIGIN domain |
