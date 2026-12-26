require('dotenv').config();
const express = require('express');
const http = require('http');
const { WebSocketServer } = require('ws');
const path = require('path');
const jwt = require('jsonwebtoken');
const helmet = require('helmet');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const stripe = require('stripe');
const multer = require('multer');
const sharp = require('sharp');
const { S3Client, PutObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const db = require('./db');
const agent = require('./services/ai-agent');
const { printOrderTicket } = require('./services/printer');

// ── Table session tokens (spam protection) ──
const tableSessions = new Map();
const TABLE_SESSION_TTL = 2 * 60 * 60 * 1000; // 2 hours

function createTableSession(slug, tableNum) {
  const token = crypto.randomBytes(16).toString('hex');
  const key = `${slug}:${tableNum}:${token}`;
  tableSessions.set(key, { slug, tableNum, createdAt: Date.now() });
  return token;
}

function validateTableSession(slug, tableNum, token) {
  if (!token) return false;
  const key = `${slug}:${tableNum}:${token}`;
  const session = tableSessions.get(key);
  if (!session) return false;
  if (Date.now() - session.createdAt > TABLE_SESSION_TTL) {
    tableSessions.delete(key);
    return false;
  }
  return true;
}

// Clean up expired sessions every 30 minutes
setInterval(() => {
  const now = Date.now();
  for (const [key, session] of tableSessions) {
    if (now - session.createdAt > TABLE_SESSION_TTL) tableSessions.delete(key);
  }
}, 30 * 60 * 1000);

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

const JWT_SECRET = process.env.JWT_SECRET || 'orderbot-secret-change-in-production';
const STRIPE_SECRET = process.env.STRIPE_SECRET_KEY;
const STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET;
const stripeClient = STRIPE_SECRET ? stripe(STRIPE_SECRET) : null;

// ── Cloudflare R2 (S3-compatible) ──
const R2_ACCOUNT_ID = process.env.R2_ACCOUNT_ID;
const R2_ACCESS_KEY = process.env.R2_ACCESS_KEY_ID;
const R2_SECRET_KEY = process.env.R2_SECRET_ACCESS_KEY;
const R2_BUCKET = process.env.R2_BUCKET_NAME || 'orderbot-images';
const R2_PUBLIC_URL = process.env.R2_PUBLIC_URL; // e.g. https://images.yourdomain.com

const r2Client = R2_ACCOUNT_ID && R2_ACCESS_KEY ? new S3Client({
  region: 'auto',
  endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: R2_ACCESS_KEY, secretAccessKey: R2_SECRET_KEY },
}) : null;

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 }, fileFilter: (req, file, cb) => {
  if (file.mimetype.startsWith('image/')) cb(null, true);
  else cb(new Error('Only images allowed'));
}});

// ── Production middleware ──
app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
const allowedOrigins = process.env.CORS_ORIGIN && process.env.CORS_ORIGIN !== '*'
  ? process.env.CORS_ORIGIN.split(',').map(o => o.trim())
  : null;
app.use(cors({
  origin: allowedOrigins ? (origin, cb) => {
    if (!origin || allowedOrigins.includes(origin)) cb(null, true);
    else cb(new Error('Not allowed by CORS'));
  } : '*'
}));

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later' }
});
app.use('/api/', apiLimiter);

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { error: 'Too many login attempts, try again in 15 minutes' }
});
app.use('/api/admin/login', authLimiter);
app.use('/api/owner/login', authLimiter);

const orderLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  message: { error: 'Too many orders, slow down' }
});

const simulatorLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  message: { error: 'Slow down! Too many messages' }
});

function sanitize(str) {
  if (typeof str !== 'string') return str;
  return str.replace(/[<>&"']/g, c => ({ '<':'&lt;', '>':'&gt;', '&':'&amp;', '"':'&quot;', "'":'&#x27;' }[c]));
}

function sanitizeObj(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  const clean = Array.isArray(obj) ? [] : {};
  for (const [k, v] of Object.entries(obj)) {
    clean[k] = typeof v === 'string' ? sanitize(v) : typeof v === 'object' ? sanitizeObj(v) : v;
  }
  return clean;
}

// Stripe webhook needs raw body — must be before express.json()
app.post('/api/stripe/webhook', express.raw({ type: 'application/json' }), (req, res) => {
  if (!stripeClient || !STRIPE_WEBHOOK_SECRET) return res.status(400).json({ error: 'Stripe not configured' });
  let event;
  try {
    event = stripeClient.webhooks.constructEvent(req.body, req.headers['stripe-signature'], STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error('Stripe webhook error:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  if (event.type === 'checkout.session.completed') {
    const session = event.data.object;
    const { restaurantSlug, phone } = session.metadata || {};
    if (restaurantSlug && phone) {
      const restaurant = db.getRestaurantBySlug(restaurantSlug);
      if (restaurant) {
        const result = agent.handlePaymentComplete(restaurant, phone);
        if (result.kitchenAlert && result.order) {
          broadcastToKitchen(restaurant.id, { type: 'new_order', order: result.order, time: new Date().toISOString() });
        }
        // Status update sent via WebSocket to ordering page
      }
    }
  }

  if (event.type === 'customer.subscription.updated' || event.type === 'customer.subscription.deleted') {
    const sub = event.data.object;
    const restaurants = db.getAllRestaurants();
    const r = restaurants.find(r => r.stripeCustomerId === sub.customer);
    if (r) {
      db.updateRestaurant(r.id, {
        subscriptionStatus: sub.status === 'active' ? 'active' : 'inactive',
        subscriptionId: sub.id,
      });
    }
  }

  res.json({ received: true });
});

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// CSRF protection: state-changing API requests must send JSON or multipart (file uploads)
app.use('/api', (req, res, next) => {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    const ct = req.headers['content-type'] || '';
    if (!ct.includes('application/json') && !ct.includes('multipart/form-data')) {
      return res.status(415).json({ error: 'Content-Type must be application/json' });
    }
  }
  next();
});

app.get('/', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'landing.html')));

app.use(express.static(path.join(__dirname, '..', 'public')));

// ── JWT helpers ──
function signToken(payload, expiresIn = '24h') {
  return jwt.sign(payload, JWT_SECRET, { expiresIn });
}

function verifyToken(req, res, next) {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return res.status(401).json({ error: 'No token provided' });
  try {
    req.user = jwt.verify(auth.slice(7), JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
  next();
}

function requireOwner(req, res, next) {
  if (req.user?.role !== 'owner' && req.user?.role !== 'admin') return res.status(403).json({ error: 'Owner access required' });
  if (req.user.role === 'owner' && req.user.restaurantId) {
    const restaurant = db.getRestaurantBySlug(req.params.slug);
    if (!restaurant || restaurant.id !== req.user.restaurantId) return res.status(403).json({ error: 'Not your restaurant' });
  }
  next();
}

// ── WebSocket (keyed by restaurant for kitchen, by orderId for customers, games) ──
const kitchenClients = new Map();
const customerClients = new Map();
const gameScores = new Map();
const gamePlayers = new Map();

wss.on('connection', (ws, req) => {
  const url = new URL(req.url, 'http://localhost');
  const restaurantId = url.searchParams.get('restaurant');
  const orderId = url.searchParams.get('order');
  if (orderId) {
    if (!customerClients.has(orderId)) customerClients.set(orderId, new Set());
    customerClients.get(orderId).add(ws);
    ws.on('close', () => {
      const set = customerClients.get(orderId);
      if (set) { set.delete(ws); if (!set.size) customerClients.delete(orderId); }
    });
  } else if (restaurantId) {
    if (!kitchenClients.has(restaurantId)) kitchenClients.set(restaurantId, new Set());
    kitchenClients.get(restaurantId).add(ws);
    const r = db.getRestaurant(restaurantId);
    ws._restaurantSlug = r?.slug;
    ws._restaurantId = restaurantId;
    ws.on('close', () => {
      const set = kitchenClients.get(restaurantId);
      if (set) { set.delete(ws); if (!set.size) kitchenClients.delete(restaurantId); }
    });
  }

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw);
      if (msg.type === 'game_join' || msg.type === 'game_playing' || msg.type === 'game_score') {
        const key = msg.slug;
        if (!key) return;
        ws._gameSlug = key;
        ws._gameTable = msg.table;

        if (msg.type === 'game_join') {
          if (!gamePlayers.has(key)) gamePlayers.set(key, new Map());
          gamePlayers.get(key).set(msg.playerId, { table: msg.table, game: null });
          broadcastGamePlayers(key);
        }
        if (msg.type === 'game_playing') {
          if (gamePlayers.has(key) && gamePlayers.get(key).has(msg.playerId || ws._gamePlayerId)) {
            const p = gamePlayers.get(key).get(msg.playerId || ws._gamePlayerId);
            if (p) p.game = msg.game;
          }
          ws._gamePlayerId = msg.playerId || ws._gamePlayerId;
          broadcastGamePlayers(key);
        }
        if (msg.type === 'game_score') {
          if (!gameScores.has(key)) gameScores.set(key, { tap: [], memory: [], reaction: [] });
          const scores = gameScores.get(key);
          if (scores[msg.game]) {
            const existing = scores[msg.game].findIndex(s => s.playerId === msg.playerId);
            const entry = { playerId: msg.playerId, table: msg.table, score: msg.score, display: msg.detail, time: Date.now() };
            if (existing >= 0) {
              if (msg.game === 'memory' ? msg.score < scores[msg.game][existing].score : msg.score > scores[msg.game][existing].score) {
                scores[msg.game][existing] = entry;
              }
            } else {
              scores[msg.game].push(entry);
            }
            scores[msg.game].sort((a, b) => msg.game === 'memory' ? a.score - b.score : b.score - a.score);
            broadcastGameLeaderboard(key, msg.game, scores[msg.game]);
          }
        }
      }
    } catch {}
  });

  ws.on('close', () => {
    if (ws._gameSlug && ws._gamePlayerId) {
      const players = gamePlayers.get(ws._gameSlug);
      if (players) {
        players.delete(ws._gamePlayerId);
        broadcastGamePlayers(ws._gameSlug);
      }
    }
  });
});

function broadcastGameLeaderboard(slug, game, scores) {
  const msg = JSON.stringify({ type: 'game_leaderboard', game, scores: scores.slice(0, 10) });
  wss.clients.forEach(client => {
    if (client.readyState === 1 && client._gameSlug === slug) client.send(msg);
  });
}

function broadcastGamePlayers(slug) {
  const players = gamePlayers.get(slug);
  if (!players) return;
  const counts = { tap: 0, memory: 0, reaction: 0 };
  for (const [, p] of players) { if (p.game && counts[p.game] !== undefined) counts[p.game]++; }
  const msg = JSON.stringify({ type: 'game_players', counts });
  wss.clients.forEach(client => {
    if (client.readyState === 1 && client._gameSlug === slug) client.send(msg);
  });
}

function broadcastToKitchen(restaurantId, data) {
  const clients = kitchenClients.get(restaurantId);
  if (!clients) return;
  const msg = JSON.stringify(data);
  for (const ws of clients) { if (ws.readyState === 1) ws.send(msg); }
}

function broadcastToCustomer(orderId, data) {
  const clients = customerClients.get(orderId);
  if (!clients) return;
  const msg = JSON.stringify(data);
  for (const ws of clients) { if (ws.readyState === 1) ws.send(msg); }
}

// ── Seed demo restaurant ──
async function ensureDemoRestaurant() {
  if (db.getAllRestaurants().length === 0) {
    const r = db.createRestaurant({
      name: 'BurgerBot Kitchen',
      slug: 'burgerbot',
      ownerName: 'Demo Owner',
      ownerEmail: 'owner@burgerbot.com',
      ownerPassword: await bcrypt.hash('demo123', 10),
      kitchenPin: await bcrypt.hash('1234', 10),
      logo: '🍔',
      tables: 15,
      googleReviewUrl: 'https://g.page/review',
      address: '123 Food Street, Calgary AB',
    });
    const categories = [
      { name: 'Burgers', emoji: '🍔', items: [
        { id: `${r.id}-b1`, name: 'Classic Beef Patty', price: 8.99, description: 'Juicy beef with lettuce, tomato & secret sauce', available: true },
        { id: `${r.id}-b2`, name: 'Chicken Burger', price: 7.99, description: 'Crispy chicken breast with mayo & pickles', available: true },
        { id: `${r.id}-b3`, name: 'Veggie Burger', price: 7.49, description: 'Plant-based patty with avocado & sprouts', available: true },
        { id: `${r.id}-b4`, name: 'Double Smash Burger', price: 11.99, description: 'Two smashed patties with cheese & caramelized onions', available: true },
      ]},
      { name: 'Pizza', emoji: '🍕', items: [
        { id: `${r.id}-p1`, name: 'Margherita', price: 10.99, description: 'Fresh mozzarella, basil & tomato sauce', available: true },
        { id: `${r.id}-p2`, name: 'Pepperoni', price: 12.99, description: 'Loaded with pepperoni & mozzarella', available: true },
        { id: `${r.id}-p3`, name: 'BBQ Chicken', price: 13.99, description: 'BBQ sauce, chicken, red onion & cilantro', available: true },
      ]},
      { name: 'Drinks', emoji: '🥤', items: [
        { id: `${r.id}-d1`, name: 'Coca-Cola', price: 2.49, description: 'Classic Coke (330ml)', available: true },
        { id: `${r.id}-d2`, name: 'Fresh Lemonade', price: 3.49, description: 'Freshly squeezed with mint', available: true },
        { id: `${r.id}-d3`, name: 'Milkshake', price: 4.99, description: 'Chocolate, vanilla or strawberry', available: true },
      ]},
      { name: 'Sides', emoji: '🍟', items: [
        { id: `${r.id}-s1`, name: 'French Fries', price: 3.49, description: 'Crispy golden fries with seasoning', available: true },
        { id: `${r.id}-s2`, name: 'Onion Rings', price: 3.99, description: 'Beer-battered onion rings', available: true },
        { id: `${r.id}-s3`, name: 'Mozzarella Sticks', price: 4.99, description: '6 pieces with marinara dip', available: true },
      ]},
    ];
    db.updateMenu(r.id, categories);
    console.log(`  Demo restaurant "${r.name}" created (slug: ${r.slug})`);
  }
}

// ══════════════════════════════════════
// VISUAL MENU
// ══════════════════════════════════════
app.get('/menu/:slug', (req, res) => {
  const table = req.query.table;
  const token = req.query.token;
  if (table && token) {
    const menuHtml = require('fs').readFileSync(path.join(__dirname, '..', 'public', 'menu.html'), 'utf8');
    const injected = menuHtml.replace('</head>', `<script>window.TABLE_TOKEN='${token}';</script></head>`);
    return res.send(injected);
  }
  res.sendFile(path.join(__dirname, '..', 'public', 'menu.html'));
});

app.get('/api/menu/:slug', (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Not found' });
  const menu = db.getMenu(restaurant.id);
  res.json({ categories: menu.categories || [] });
});

app.post('/api/menu-order/:slug', orderLimiter, (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Restaurant not found' });
  const { phone, name, items, specialInstructions, deliveryType, address, paymentMethod, tableNumber, tableToken } = req.body;
  if (!items || !Array.isArray(items) || !items.length || items.length > 50) return res.status(400).json({ error: 'Invalid order items' });
  if (tableNumber && !validateTableSession(req.params.slug, tableNumber, tableToken)) {
    return res.status(403).json({ error: 'Invalid or expired session. Please scan the QR code again.' });
  }

  const cleanName = sanitize((name || 'Guest').slice(0, 100));
  const cleanPhone = sanitize((phone || 'web-' + Date.now()).slice(0, 30));
  if (cleanName && cleanPhone) db.upsertCustomer(restaurant.id, cleanPhone, { name: cleanName });

  const cleanItems = items.slice(0, 50).map(i => ({
    id: sanitize(String(i.id || '').slice(0, 50)),
    name: sanitize(String(i.name || '').slice(0, 200)),
    price: Math.max(0, Math.min(9999, Number(i.price) || 0)),
    qty: Math.max(1, Math.min(20, parseInt(i.qty) || 1))
  }));
  const cleanInstructions = Array.isArray(specialInstructions) ? specialInstructions.slice(0, 20).map(s => sanitize(String(s).slice(0, 500))) : [];
  const cart = { items: cleanItems, specialInstructions: cleanInstructions };
  const cleanAddress = address ? sanitize(String(address).slice(0, 500)) : null;
  const order = db.createOrder(restaurant.id, cleanPhone, cart, deliveryType || 'dine_in', cleanAddress, paymentMethod || 'cash', tableNumber);
  broadcastToKitchen(restaurant.id, { type: 'new_order', order, time: new Date().toISOString() });

  // Auto-print if printer is configured
  if (restaurant.printerEnabled && restaurant.printerIp) {
    printOrderTicket(restaurant.printerIp, { ...order, customerName: cleanName }, restaurant.name)
      .catch(err => console.error('Print failed:', err));
  }

  res.json({ success: true, orderId: order.id, shortId: order.shortId, estimatedMinutes: order.estimatedMinutes });
});

// ══════════════════════════════════════
// ORDERING API (chat bot)
// ══════════════════════════════════════
app.post('/api/simulate/:slug', simulatorLimiter, (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Restaurant not found' });
  const { phone, message, name } = req.body;
  if (!phone || !message) return res.status(400).json({ error: 'phone and message required' });
  if (name) db.upsertCustomer(restaurant.id, phone, { name });

  const responses = agent.processMessage(restaurant, phone, message);
  const results = [];
  for (const resp of responses) {
    if (resp.humanHandoff) {
      broadcastToKitchen(restaurant.id, { type: 'human_handoff', phone, name, message: resp.originalMessage, time: new Date().toISOString() });
      results.push({ type: 'human_handoff', message: resp.originalMessage });
      continue;
    }
    if (resp.kitchenAlert && resp.order) {
      broadcastToKitchen(restaurant.id, { type: 'new_order', order: resp.order, time: new Date().toISOString() });
    }
    if (resp.text) results.push({ type: 'bot', text: resp.text });
  }
  res.json({ responses: results });
});

// ══════════════════════════════════════
// KITCHEN API (PIN protected)
// ══════════════════════════════════════
app.post('/api/kitchen/:slug/login', authLimiter, async (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Not found' });
  const { pin } = req.body;
  if (!pin) return res.status(401).json({ error: 'Invalid PIN' });
  const match = restaurant.kitchenPin.startsWith('$2')
    ? await bcrypt.compare(pin, restaurant.kitchenPin)
    : pin === restaurant.kitchenPin;
  if (!match) return res.status(401).json({ error: 'Invalid PIN' });
  if (!restaurant.kitchenPin.startsWith('$2')) {
    db.updateRestaurant(restaurant.id, { kitchenPin: await bcrypt.hash(pin, 10) });
  }
  const token = signToken({ role: 'kitchen', restaurantId: restaurant.id, slug: restaurant.slug });
  res.json({ token, kitchenAccessKey: restaurant.kitchenAccessKey });
});

function requireKitchenOrOwner(req, res, next) {
  if (req.user && (req.user.role === 'kitchen' || req.user.role === 'owner') && req.user.slug === req.params.slug) return next();
  res.status(403).json({ error: 'Forbidden' });
}

app.get('/api/kitchen/:slug/orders', verifyToken, requireKitchenOrOwner, (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Not found' });
  res.json(db.getRestaurantOrders(restaurant.id));
});

app.post('/api/orders/:id/status', verifyToken, (req, res) => {
  if (!req.user || !['kitchen', 'owner', 'admin'].includes(req.user.role)) return res.status(403).json({ error: 'Forbidden' });
  const { status } = req.body;
  const validStatuses = ['confirmed', 'preparing', 'ready', 'out_for_delivery', 'delivered', 'picked_up', 'served', 'cancelled'];
  if (!validStatuses.includes(status)) return res.status(400).json({ error: 'Invalid status' });
  const order = db.updateOrderStatus(req.params.id, status);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  broadcastToKitchen(order.restaurantId, { type: 'status_update', order, time: new Date().toISOString() });
  broadcastToCustomer(req.params.id, { type: 'status_update', status, orderId: req.params.id });
  res.json(order);
});

app.post('/api/reply', (req, res) => {
  const { phone, message, restaurantId } = req.body;
  if (!phone || !message) return res.status(400).json({ error: 'phone and message required' });
  res.json({ sent: true });
});

app.post('/api/call-server/:slug', orderLimiter, (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Not found' });
  const { tableNumber, request } = req.body;
  const cleanTable = sanitize(String(tableNumber || '').slice(0, 10));
  const cleanRequest = sanitize(String(request || 'Need assistance').slice(0, 200));
  broadcastToKitchen(restaurant.id, {
    type: 'call_server',
    tableNumber: cleanTable,
    request: cleanRequest,
    time: new Date().toISOString()
  });
  res.json({ success: true });
});

app.get('/api/restaurant/:slug/upsells', (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Not found' });
  const menuData = db.getMenu(restaurant.id);
  if (!menuData || !menuData.categories) return res.json({ suggestions: [] });

  const cartItemIds = (req.query.cart || '').split(',').filter(Boolean);
  const cartCategories = new Set();

  const categoryMap = {};
  for (const cat of menuData.categories) {
    const lowerName = cat.name.toLowerCase();
    for (const item of cat.items) {
      categoryMap[item.id] = lowerName;
      if (cartItemIds.includes(item.id)) cartCategories.add(lowerName);
    }
  }

  const hasDrink = [...cartCategories].some(c => c.includes('drink') || c.includes('beverage') || c.includes('coffee') || c.includes('tea') || c.includes('juice') || c.includes('shake') || c.includes('smoothie'));
  const hasFood = [...cartCategories].some(c => !c.includes('drink') && !c.includes('beverage') && !c.includes('coffee') && !c.includes('tea') && !c.includes('juice'));
  const hasSide = [...cartCategories].some(c => c.includes('side') || c.includes('dessert') || c.includes('snack') || c.includes('pastry') || c.includes('bakery'));

  const drinks = [];
  const sides = [];
  const upgrades = [];

  for (const cat of menuData.categories) {
    const lowerName = cat.name.toLowerCase();
    for (const item of cat.items) {
      if (item.available === false || cartItemIds.includes(item.id)) continue;
      const price = item.sizes && item.sizes.length > 0 ? item.sizes[0].price : item.price;
      const entry = { id: item.id, name: item.name, price, emoji: cat.emoji || '', image: item.image || null };

      const isDrinkCat = lowerName.includes('drink') || lowerName.includes('beverage') || lowerName.includes('coffee') || lowerName.includes('tea') || lowerName.includes('juice') || lowerName.includes('shake') || lowerName.includes('smoothie');
      const isSideCat = lowerName.includes('side') || lowerName.includes('dessert') || lowerName.includes('snack') || lowerName.includes('pastry') || lowerName.includes('bakery');

      if (isDrinkCat) drinks.push(entry);
      else if (isSideCat) sides.push(entry);
      else upgrades.push(entry);
    }
  }

  const shuffle = arr => arr.sort(() => Math.random() - 0.5);
  const suggestions = [];

  // Smart rules: suggest what's missing from the order
  if (hasFood && !hasDrink && drinks.length) {
    // Got food but no drink → suggest a drink
    suggestions.push(...shuffle(drinks).slice(0, 2));
  }
  if (hasDrink && !hasFood && upgrades.length) {
    // Got drink but no food → suggest food
    suggestions.push(...shuffle(upgrades).slice(0, 2));
  }
  if (!hasSide && sides.length) {
    // No side/dessert → suggest one
    suggestions.push(...shuffle(sides).slice(0, 1));
  }

  // Fill remaining slots with popular items (cheapest = impulse buys)
  if (suggestions.length < 3) {
    const remaining = [...drinks, ...sides, ...upgrades]
      .filter(s => !suggestions.find(x => x.id === s.id))
      .sort((a, b) => a.price - b.price);
    suggestions.push(...remaining.slice(0, 3 - suggestions.length));
  }

  // Add upsell reason text
  const labeled = suggestions.slice(0, 3).map(s => {
    if (hasFood && !hasDrink && drinks.find(d => d.id === s.id)) s.reason = 'Goes great with your meal';
    else if (hasDrink && !hasFood && upgrades.find(u => u.id === s.id)) s.reason = 'Pair it with a bite';
    else if (!hasSide && sides.find(d => d.id === s.id)) s.reason = 'Add a treat';
    else s.reason = 'Popular pick';
    return s;
  });

  // Also check owner-defined upsell rules
  const customRules = restaurant.upsellRules || [];
  for (const rule of customRules) {
    if (cartItemIds.includes(rule.whenItem) && !cartItemIds.includes(rule.suggestItem)) {
      const cat = menuData.categories.find(c => c.items.some(i => i.id === rule.suggestItem));
      if (cat) {
        const item = cat.items.find(i => i.id === rule.suggestItem);
        if (item && item.available !== false) {
          const price = item.sizes && item.sizes.length > 0 ? item.sizes[0].price : item.price;
          labeled.unshift({ id: item.id, name: item.name, price, emoji: cat.emoji || '', image: item.image || null, reason: rule.reason || 'Chef recommends' });
        }
      }
    }
  }

  res.json({ suggestions: labeled.slice(0, 4) });
});

// ══════════════════════════════════════
// RESTAURANT OWNER API (JWT protected)
// ══════════════════════════════════════
app.post('/api/owner/login', async (req, res) => {
  const { slug, password } = req.body;
  const restaurant = db.getRestaurantBySlug(slug);
  if (!restaurant) return res.status(401).json({ error: 'Invalid credentials' });
  const match = restaurant.ownerPassword.startsWith('$2')
    ? await bcrypt.compare(password, restaurant.ownerPassword)
    : password === restaurant.ownerPassword;
  if (!match) return res.status(401).json({ error: 'Invalid credentials' });
  if (!restaurant.ownerPassword.startsWith('$2')) {
    db.updateRestaurant(restaurant.id, { ownerPassword: await bcrypt.hash(password, 10) });
  }
  const token = signToken({ role: 'owner', restaurantId: restaurant.id, slug: restaurant.slug });
  res.json({ token, restaurant: sanitizeRestaurant(restaurant), ownerAccessKey: restaurant.ownerAccessKey, kitchenAccessKey: restaurant.kitchenAccessKey });
});

app.get('/api/owner/:slug/access-links', verifyToken, requireOwner, (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Not found' });
  res.json({
    ownerAccessKey: restaurant.ownerAccessKey,
    kitchenAccessKey: restaurant.kitchenAccessKey,
  });
});

app.get('/api/owner/:slug/stats', verifyToken, requireOwner, (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Not found' });
  res.json(db.getRestaurantStats(restaurant.id));
});

app.get('/api/owner/:slug/menu', verifyToken, requireOwner, (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Not found' });
  res.json(db.getMenu(restaurant.id));
});

app.put('/api/owner/:slug/menu', verifyToken, requireOwner, (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Not found' });
  if (!req.body.categories || !Array.isArray(req.body.categories)) return res.status(400).json({ error: 'categories array required' });
  db.updateMenu(restaurant.id, req.body.categories);
  res.json({ success: true });
});

// ── Menu item image upload ──
app.post('/api/owner/:slug/menu/upload-image', verifyToken, requireOwner, upload.single('image'), async (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Not found' });
  if (!req.file) return res.status(400).json({ error: 'No image file provided' });

  const { itemId, categoryName } = req.body;
  if (!itemId) return res.status(400).json({ error: 'itemId required' });

  try {
    const resized = await sharp(req.file.buffer)
      .resize(600, 400, { fit: 'cover', position: 'center' })
      .jpeg({ quality: 80 })
      .toBuffer();

    const key = `${restaurant.slug}/${itemId}-${Date.now()}.jpg`;

    if (r2Client) {
      await r2Client.send(new PutObjectCommand({
        Bucket: R2_BUCKET,
        Key: key,
        Body: resized,
        ContentType: 'image/jpeg',
      }));
      const imageUrl = R2_PUBLIC_URL ? `${R2_PUBLIC_URL}/${key}` : `https://${R2_BUCKET}.${R2_ACCOUNT_ID}.r2.dev/${key}`;

      const menu = db.getMenu(restaurant.id);
      for (const cat of menu.categories) {
        const item = cat.items.find(i => i.id === itemId);
        if (item) { item.image = imageUrl; break; }
      }
      db.updateMenu(restaurant.id, menu.categories);
      res.json({ success: true, imageUrl });
    } else {
      // Fallback: save to local /uploads folder
      const uploadsDir = path.join(__dirname, '..', 'public', 'uploads', restaurant.slug);
      const fs = require('fs');
      if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });
      const filename = `${itemId}-${Date.now()}.jpg`;
      fs.writeFileSync(path.join(uploadsDir, filename), resized);
      const imageUrl = `/uploads/${restaurant.slug}/${filename}`;

      const menu = db.getMenu(restaurant.id);
      for (const cat of menu.categories) {
        const item = cat.items.find(i => i.id === itemId);
        if (item) { item.image = imageUrl; break; }
      }
      db.updateMenu(restaurant.id, menu.categories);
      res.json({ success: true, imageUrl });
    }
  } catch (err) {
    console.error('Image upload error:', err);
    res.status(500).json({ error: 'Image upload failed' });
  }
});

app.put('/api/owner/:slug/settings', verifyToken, requireOwner, async (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Not found' });
  const allowed = ['name', 'welcomeMessage', 'googleReviewUrl', 'currency', 'estimatedPrepTime', 'deliveryEnabled', 'pickupEnabled', 'primaryColor', 'logo', 'address', 'businessHours', 'tables', 'kitchenPin'];
  const update = {};
  for (const key of allowed) { if (req.body[key] !== undefined) update[key] = req.body[key]; }
  if (update.kitchenPin) update.kitchenPin = await bcrypt.hash(update.kitchenPin, 10);
  db.updateRestaurant(restaurant.id, update);
  res.json({ success: true, restaurant: sanitizeRestaurant(db.getRestaurant(restaurant.id)) });
});

app.put('/api/owner/:slug/password', verifyToken, requireOwner, async (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Not found' });
  const { currentPassword, newPassword } = req.body;
  const match = restaurant.ownerPassword.startsWith('$2')
    ? await bcrypt.compare(currentPassword, restaurant.ownerPassword)
    : currentPassword === restaurant.ownerPassword;
  if (!match) return res.status(401).json({ error: 'Current password is wrong' });
  if (!newPassword || newPassword.length < 6) return res.status(400).json({ error: 'New password must be at least 6 characters' });
  db.updateRestaurant(restaurant.id, { ownerPassword: await bcrypt.hash(newPassword, 10) });
  res.json({ success: true });
});

app.get('/api/owner/:slug/customers', verifyToken, requireOwner, (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Not found' });
  res.json(db.getRestaurantCustomers(restaurant.id));
});

app.get('/api/owner/:slug/orders', verifyToken, requireOwner, (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Not found' });
  res.json(db.getRestaurantOrders(restaurant.id));
});

// ══════════════════════════════════════
// PLATFORM ADMIN API (JWT protected)
// ══════════════════════════════════════
app.post('/api/admin/login', (req, res) => {
  if (!db.verifyAdmin(req.body.password)) return res.status(401).json({ error: 'Wrong password' });
  const token = signToken({ role: 'admin' });
  res.json({ token });
});

app.get('/api/admin/stats', verifyToken, requireAdmin, (req, res) => {
  res.json(db.getPlatformStats());
});

app.get('/api/admin/restaurants', verifyToken, requireAdmin, (req, res) => {
  const restaurants = db.getAllRestaurants();
  res.json(restaurants.map(r => ({
    ...sanitizeRestaurant(r),
    stats: db.getRestaurantStats(r.id),
  })));
});

app.post('/api/admin/restaurants', verifyToken, requireAdmin, async (req, res) => {
  const { name, slug } = req.body;
  if (!name) return res.status(400).json({ error: 'Restaurant name is required' });
  if (slug && db.getRestaurantBySlug(slug)) return res.status(409).json({ error: 'That slug is already taken' });
  const data = { ...req.body };
  if (data.ownerPassword) data.ownerPassword = await bcrypt.hash(data.ownerPassword, 10);
  if (data.kitchenPin) data.kitchenPin = await bcrypt.hash(data.kitchenPin, 10);
  const restaurant = db.createRestaurant(data);
  res.json(sanitizeRestaurant(restaurant));
});

app.put('/api/admin/restaurants/:id', verifyToken, requireAdmin, (req, res) => {
  const restaurant = db.updateRestaurant(req.params.id, req.body);
  if (!restaurant) return res.status(404).json({ error: 'Not found' });
  res.json(sanitizeRestaurant(restaurant));
});

app.delete('/api/admin/restaurants/:id', verifyToken, requireAdmin, (req, res) => {
  db.deleteRestaurant(req.params.id);
  res.json({ deleted: true });
});

// ── Admin: create Stripe subscription for a restaurant ──
app.post('/api/admin/restaurants/:id/subscription', verifyToken, requireAdmin, async (req, res) => {
  if (!stripeClient) return res.status(400).json({ error: 'Stripe not configured. Set STRIPE_SECRET_KEY in .env' });
  const restaurant = db.getRestaurant(req.params.id);
  if (!restaurant) return res.status(404).json({ error: 'Not found' });

  try {
    let customerId = restaurant.stripeCustomerId;
    if (!customerId) {
      const customer = await stripeClient.customers.create({
        name: restaurant.name,
        email: restaurant.ownerEmail,
        metadata: { restaurantId: restaurant.id, slug: restaurant.slug }
      });
      customerId = customer.id;
      db.updateRestaurant(restaurant.id, { stripeCustomerId: customerId });
    }

    const session = await stripeClient.checkout.sessions.create({
      customer: customerId,
      mode: 'subscription',
      line_items: [{
        price_data: {
          currency: 'usd',
          product_data: { name: `QRWaiter Pro — ${restaurant.name}` },
          unit_amount: (req.body.monthlyPrice || 19900),
          recurring: { interval: 'month' },
        },
        quantity: 1,
      }],
      success_url: `${process.env.BASE_URL || 'http://localhost:3000'}/admin?subscription=success`,
      cancel_url: `${process.env.BASE_URL || 'http://localhost:3000'}/admin?subscription=cancelled`,
      metadata: { restaurantId: restaurant.id },
    });

    res.json({ checkoutUrl: session.url, sessionId: session.id });
  } catch (err) {
    console.error('Stripe subscription error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ══════════════════════════════════════
// STRIPE PAYMENT INTENT (for Google Pay / Apple Pay)
// ══════════════════════════════════════
app.post('/api/payment-intent/:slug', orderLimiter, async (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Restaurant not found' });
  if (!stripeClient) return res.status(400).json({ error: 'Stripe not configured' });

  const { amount, orderId } = req.body;
  if (!amount || amount <= 0) return res.status(400).json({ error: 'Invalid amount' });

  try {
    const paymentIntent = await stripeClient.paymentIntents.create({
      amount: Math.round(amount * 100),
      currency: restaurant.currency === '€' ? 'eur' : 'cad',
      metadata: { restaurantSlug: restaurant.slug, orderId: orderId || '' },
    });
    res.json({ clientSecret: paymentIntent.client_secret });
  } catch (err) {
    console.error('Payment intent error:', err);
    res.status(500).json({ error: 'Payment setup failed' });
  }
});

// Stripe publishable key for client
app.get('/api/stripe-key', (req, res) => {
  const key = process.env.STRIPE_PUBLISHABLE_KEY || '';
  res.json({ publishableKey: key, configured: !!key });
});

// ══════════════════════════════════════
// REAL STRIPE CHECKOUT (customer payment)
// ══════════════════════════════════════
app.post('/api/checkout/:slug', async (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Not found' });
  const { phone } = req.body;
  if (!phone) return res.status(400).json({ error: 'phone required' });

  const cart = db.getCart(restaurant.id, phone);
  if (!cart.items.length) return res.status(400).json({ error: 'Cart is empty' });

  if (!stripeClient) {
    // Fallback: simulated payment page when Stripe isn't configured
    const total = db.getCartTotal(cart);
    const paymentUrl = `${process.env.BASE_URL || 'http://localhost:3000'}/pay/${restaurant.slug}?phone=${encodeURIComponent(phone)}&amount=${total.toFixed(2)}`;
    return res.json({ paymentUrl, simulated: true });
  }

  try {
    const lineItems = cart.items.map(item => ({
      price_data: {
        currency: restaurant.currency === '$' ? 'usd' : restaurant.currency === '€' ? 'eur' : 'usd',
        product_data: { name: item.name },
        unit_amount: Math.round(item.price * 100),
      },
      quantity: item.qty,
    }));

    const session = await stripeClient.checkout.sessions.create({
      mode: 'payment',
      line_items: lineItems,
      success_url: `${process.env.BASE_URL || 'http://localhost:3000'}/payment-success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${process.env.BASE_URL || 'http://localhost:3000'}/order/${restaurant.slug}`,
      metadata: { restaurantSlug: restaurant.slug, phone },
      payment_intent_data: {
        metadata: { restaurantSlug: restaurant.slug, phone },
      },
    });

    res.json({ paymentUrl: session.url, sessionId: session.id });
  } catch (err) {
    console.error('Stripe checkout error:', err);
    res.status(500).json({ error: 'Payment setup failed' });
  }
});

// ══════════════════════════════════════
// SIMULATED PAYMENT FALLBACK (no Stripe)
// ══════════════════════════════════════
app.get('/pay/:slug', (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  const { phone, amount } = req.query;
  const name = restaurant ? restaurant.name : 'Restaurant';
  const logo = restaurant ? restaurant.logo : '🍔';
  res.send(`<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pay — ${name}</title>
<style>*{margin:0;padding:0;box-sizing:border-box}body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#f0f2f5;min-height:100vh;display:flex;align-items:center;justify-content:center}.card{background:white;padding:2rem;border-radius:16px;box-shadow:0 2px 16px rgba(0,0,0,.1);max-width:400px;width:90%;text-align:center}h2{margin-bottom:.5rem}.amount{font-size:2rem;font-weight:700;color:#3B6CE7;margin:1rem 0}.btn{background:#0F2167;color:white;border:none;padding:1rem 2rem;border-radius:12px;font-size:1.1rem;cursor:pointer;width:100%;margin-top:1rem;font-weight:600}.btn:hover{background:#1A3080}.success{display:none}.success h2{color:#3B6CE7}</style></head><body>
<div class="card" id="p"><h2>${logo} ${name}</h2><p>Secure Payment</p><div class="amount">$${parseFloat(amount||0).toFixed(2)}</div><button class="btn" onclick="pay()">Pay Now</button><p style="margin-top:1rem;color:#666;font-size:.85rem">Secured by Stripe</p></div>
<div class="card success" id="s"><h2>Payment Successful!</h2><p style="margin-top:1rem">Return to WhatsApp — your confirmation is on its way!</p></div>
<script>async function pay(){document.getElementById('p').style.display='none';document.getElementById('s').style.display='block';await fetch('/api/payment-complete/${req.params.slug}',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({phone:'${phone}'})})}</script></body></html>`);
});

app.post('/api/payment-complete/:slug', (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Not found' });
  const { phone } = req.body;
  const result = agent.handlePaymentComplete(restaurant, phone);
  if (result.kitchenAlert && result.order) {
    broadcastToKitchen(restaurant.id, { type: 'new_order', order: result.order, time: new Date().toISOString() });
  }
  res.json({ success: true, order: result.order });
});

app.get('/payment-success', (req, res) => {
  res.send(`<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Payment Success</title>
<style>*{margin:0;padding:0;box-sizing:border-box}body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#F5F0E8;color:white;min-height:100vh;display:flex;align-items:center;justify-content:center;text-align:center}.card{padding:2rem}h1{color:#3B6CE7;font-size:2rem;margin-bottom:1rem}p{color:#4A5A8C;font-size:1.1rem}</style></head><body>
<div class="card"><h1>Payment Successful!</h1><p>Your order has been confirmed. Check WhatsApp for your order details and live updates.</p></div></body></html>`);
});

// ══════════════════════════════════════
// QR CODE GENERATION
// ══════════════════════════════════════
const QRCode = require('qrcode');

app.get('/api/qr/:slug/:tableNum', async (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Not found' });
  const baseUrl = process.env.BASE_URL || `${req.protocol}://${req.get('host')}`;
  const tableUrl = `${baseUrl}/table/${restaurant.slug}/${req.params.tableNum}`;

  try {
    const qrDataUrl = await QRCode.toDataURL(tableUrl, {
      width: 400,
      margin: 2,
      color: { dark: '#02060E', light: '#ffffff' },
      errorCorrectionLevel: 'H',
    });
    res.json({
      qrImage: qrDataUrl,
      tableUrl,
      table: req.params.tableNum,
      restaurant: restaurant.name,
    });
  } catch (err) {
    res.status(500).json({ error: 'QR generation failed' });
  }
});

app.get('/api/qr/:slug/:tableNum/image', async (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Not found' });
  const baseUrl = process.env.BASE_URL || `${req.protocol}://${req.get('host')}`;
  const tableUrl = `${baseUrl}/table/${restaurant.slug}/${req.params.tableNum}`;

  try {
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Content-Disposition', `inline; filename="table-${req.params.tableNum}-qr.png"`);
    await QRCode.toFileStream(res, tableUrl, {
      width: 600,
      margin: 3,
      color: { dark: '#02060E', light: '#ffffff' },
      errorCorrectionLevel: 'H',
    });
  } catch (err) {
    res.status(500).json({ error: 'QR generation failed' });
  }
});

app.get('/api/qr/:slug/all', async (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Not found' });
  const baseUrl = process.env.BASE_URL || `${req.protocol}://${req.get('host')}`;
  const tables = restaurant.tables || 10;
  const qrCodes = [];

  for (let i = 1; i <= tables; i++) {
    const tableUrl = `${baseUrl}/table/${restaurant.slug}/${i}`;
    const qrImage = await QRCode.toDataURL(tableUrl, {
      width: 300, margin: 2,
      color: { dark: '#02060E', light: '#ffffff' },
      errorCorrectionLevel: 'H',
    });
    qrCodes.push({ table: i, qrImage, tableUrl });
  }
  res.json({ restaurant: restaurant.name, qrCodes });
});

// ══════════════════════════════════════
// TABLE HUB (QR landing)
// ══════════════════════════════════════
app.get('/table/:slug/:tableNum', (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).send('Restaurant not found');
  const table = req.params.tableNum;
  const sessionToken = createTableSession(restaurant.slug, table);
  const hubHtml = require('fs').readFileSync(path.join(__dirname, '..', 'public', 'hub.html'), 'utf8');
  const injected = hubHtml.replace('</head>', `<script>window.SLUG='${restaurant.slug}';window.TABLE='${table}';window.TABLE_TOKEN='${sessionToken}';</script></head>`);
  res.send(injected);
});

app.get('/games/:slug', (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).send('Restaurant not found');
  res.sendFile(path.join(__dirname, '..', 'public', 'games.html'));
});

// ── Hub API endpoints ──
app.get('/api/hub/:slug/specials', (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Not found' });
  res.json({ specials: restaurant.dailySpecials || [] });
});

app.get('/api/hub/:slug/loyalty', (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Not found' });
  const phone = req.query.phone;
  if (!phone) return res.status(400).json({ error: 'Phone required' });
  const customer = db.getCustomer(restaurant.id, phone);
  const orderCount = customer ? (customer.orderCount || 0) : 0;
  const maxStamps = restaurant.loyaltyStamps || 10;
  res.json({ stamps: orderCount % maxStamps, maxStamps, restaurantName: restaurant.name, totalOrders: orderCount });
});

app.post('/api/hub/:slug/call-server', (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Not found' });
  const { table, type } = req.body;
  const labels = { water: '💧 Water', napkins: '🧻 Napkins', bill: '💳 Bill', help: '🙋 Help', cleanup: '🧹 Cleanup' };
  const alert = { id: Date.now(), table, type, label: labels[type] || type, time: new Date().toISOString() };
  broadcastToKitchen(restaurant.id, { type: 'server_call', alert });
  res.json({ success: true });
});

// ── Owner API: update hub settings ──
app.put('/api/owner/:slug/hub-settings', verifyToken, requireOwner, (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Not found' });
  const { wifiName, wifiPassword, dailySpecials, loyaltyStamps, instagramUrl, tiktokUrl, facebookUrl, socialUrl } = req.body;
  const updates = {};
  if (wifiName !== undefined) updates.wifiName = wifiName;
  if (wifiPassword !== undefined) updates.wifiPassword = wifiPassword;
  if (dailySpecials !== undefined) updates.dailySpecials = dailySpecials;
  if (loyaltyStamps !== undefined) updates.loyaltyStamps = loyaltyStamps;
  if (instagramUrl !== undefined) updates.instagramUrl = instagramUrl;
  if (tiktokUrl !== undefined) updates.tiktokUrl = tiktokUrl;
  if (facebookUrl !== undefined) updates.facebookUrl = facebookUrl;
  if (socialUrl !== undefined) updates.socialUrl = socialUrl;
  db.updateRestaurant(restaurant.id, updates);
  res.json({ success: true });
});

// ── Printer settings ──
app.put('/api/owner/:slug/printer', verifyToken, requireOwner, (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Not found' });
  const { printerIp, printerEnabled } = req.body;
  const updates = {};
  if (printerIp !== undefined) updates.printerIp = printerIp;
  if (printerEnabled !== undefined) updates.printerEnabled = !!printerEnabled;
  db.updateRestaurant(restaurant.id, updates);
  res.json({ success: true });
});

app.post('/api/owner/:slug/printer/test', verifyToken, requireOwner, async (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Not found' });
  const { printerIp } = req.body;
  if (!printerIp) return res.status(400).json({ error: 'Printer IP required' });
  const testOrder = {
    shortId: 'TEST', tableNumber: '1', paymentMethod: 'counter',
    customerName: 'Test Customer',
    cart: { items: [{ name: 'Test Item', price: 9.99, qty: 1 }], specialInstructions: ['This is a test print'] }
  };
  const result = await printOrderTicket(printerIp, testOrder, restaurant.name);
  res.json(result);
});

// ══════════════════════════════════════
// REVIEWS
// ══════════════════════════════════════
app.get('/review/:slug', (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).send('Restaurant not found');
  const orderId = req.query.order || '';
  res.send(`<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Review — ${restaurant.name}</title>
<style>*{margin:0;padding:0;box-sizing:border-box}body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#F5F0E8;color:#0F2167;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px}
.card{background:#FFFFFF;padding:2rem;border-radius:16px;max-width:440px;width:100%;text-align:center}
.logo{font-size:3rem;margin-bottom:8px}h1{font-size:1.3rem;margin-bottom:4px}
.sub{color:#4A5A8C;margin-bottom:1.5rem;font-size:.9rem}
.stars{display:flex;gap:8px;justify-content:center;margin-bottom:1.5rem}
.stars button{background:none;border:none;font-size:2.5rem;cursor:pointer;color:#EAE2D6;transition:.2s}
.stars button.on{color:#CFA544}
textarea{width:100%;padding:12px;background:#F5F0E8;border:2px solid #0F2167;border-radius:8px;color:#0F2167;font-family:inherit;font-size:14px;resize:vertical;min-height:80px;margin-bottom:12px}
input{width:100%;padding:12px;background:#F5F0E8;border:2px solid #0F2167;border-radius:8px;color:#0F2167;font-size:14px;margin-bottom:12px}
.btn{width:100%;padding:14px;background:#0F2167;color:white;border:none;border-radius:10px;font-size:1rem;font-weight:600;cursor:pointer}
.btn:hover{background:#1A3080}.btn:disabled{opacity:.5;cursor:not-allowed}
.done{display:none}.done h2{color:#3B6CE7;margin-bottom:8px}
.reviews{text-align:left;margin-top:1.5rem;border-top:2px solid #0F2167;padding-top:1rem}
.review{padding:12px;background:#F5F0E8;border-radius:8px;margin-bottom:8px;font-size:13px}
.review .name{font-weight:600;margin-bottom:4px}.review .stars-sm{color:#CFA544;font-size:14px}
.review .comment{color:#4A5A8C;margin-top:4px}.review .reply{background:#FFFFFF;padding:8px;border-radius:6px;margin-top:6px;border-left:3px solid #6B9BE8}
.review .reply .label{font-size:11px;color:#3B6CE7;font-weight:600}
.avg{font-size:2rem;font-weight:700;color:#CFA544;margin:8px 0}.avg-stars{color:#CFA544;font-size:1.2rem}
</style></head><body>
<div class="card">
<div id="form">
<div class="logo">${restaurant.logo}</div><h1>${restaurant.name}</h1>
<p class="sub">How was your experience?</p>
<div class="stars" id="starBtns">${[1,2,3,4,5].map(i => `<button onclick="setRating(${i})" id="s${i}">\u2605</button>`).join('')}</div>
<input type="text" id="reviewName" placeholder="Your name (optional)">
<textarea id="reviewComment" placeholder="Tell us about your experience..."></textarea>
<button class="btn" id="submitBtn" onclick="submitReview()" disabled>Submit Review</button>
</div>
<div class="done" id="done"><h2>Thank you!</h2><p style="color:#4A5A8C">Your feedback helps us improve.</p>
${restaurant.googleReviewUrl ? `<p style="margin-top:1rem"><a href="${restaurant.googleReviewUrl}" style="color:#3B6CE7" target="_blank">Also leave us a Google Review</a></p>` : ''}</div>
<div class="reviews" id="reviews"></div>
</div>
<script>
let rating=0;const orderId='${orderId}';
function setRating(r){rating=r;for(let i=1;i<=5;i++)document.getElementById('s'+i).classList.toggle('on',i<=r);document.getElementById('submitBtn').disabled=false}
async function submitReview(){
const body={rating,name:document.getElementById('reviewName').value||'Customer',comment:document.getElementById('reviewComment').value,orderId};
await fetch('/api/reviews/${restaurant.slug}',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
document.getElementById('form').style.display='none';document.getElementById('done').style.display='block';loadReviews()}
async function loadReviews(){
const res=await fetch('/api/reviews/${restaurant.slug}');const data=await res.json();
function makeStars(n){return '\u2605'.repeat(n)+'\u2606'.repeat(5-n)}
document.getElementById('reviews').innerHTML=data.reviews.length?'<h3 style="margin-bottom:12px">Recent Reviews</h3>'+data.reviews.slice(0,10).map(r=>
'<div class="review"><div class="name">'+r.name+'</div><div class="stars-sm">'+makeStars(r.rating)+'</div>'+(r.comment?'<div class="comment">'+r.comment+'</div>':'')+(r.reply?'<div class="reply"><div class="label">Owner Reply</div>'+r.reply+'</div>':'')+'</div>').join(''):''}
loadReviews()
</script></body></html>`);
});

app.get('/api/reviews/:slug', (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Not found' });
  const reviews = db.getRestaurantReviews(restaurant.id);
  const stats = db.getReviewStats(restaurant.id);
  res.json({ reviews, stats });
});

app.post('/api/reviews/:slug', orderLimiter, (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Not found' });
  const { rating, name, comment, orderId, phone } = req.body;
  const r = parseInt(rating);
  if (!r || r < 1 || r > 5) return res.status(400).json({ error: 'Rating 1-5 required' });
  const review = db.createReview(restaurant.id, {
    rating: r,
    name: sanitize(String(name || 'Guest').slice(0, 100)),
    comment: sanitize(String(comment || '').slice(0, 1000)),
    orderId: orderId ? sanitize(String(orderId).slice(0, 50)) : undefined,
    phone: phone ? sanitize(String(phone).slice(0, 30)) : undefined
  });
  res.json(review);
});

app.post('/api/owner/:slug/reviews/:reviewId/reply', verifyToken, requireOwner, (req, res) => {
  const { reply } = req.body;
  if (!reply) return res.status(400).json({ error: 'Reply text required' });
  const review = db.replyToReview(req.params.reviewId, sanitize(String(reply).slice(0, 1000)));
  if (!review) return res.status(404).json({ error: 'Review not found' });
  res.json(review);
});

app.get('/api/owner/:slug/reviews', verifyToken, requireOwner, (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Not found' });
  const reviews = db.getRestaurantReviews(restaurant.id);
  const stats = db.getReviewStats(restaurant.id);
  res.json({ reviews, stats });
});

// ══════════════════════════════════════
// SERVE PAGES
// ══════════════════════════════════════
function sanitizeRestaurant(r) {
  if (!r) return null;
  const { ownerPassword, whatsappToken, kitchenPin, kitchenAccessKey, ownerAccessKey, ...safe } = r;
  return safe;
}

app.get('/login', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'login.html')));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'admin.html')));
app.get('/owner/:slug', (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).send('Not found');
  const key = req.query.key;
  if (restaurant.ownerAccessKey && key !== restaurant.ownerAccessKey) {
    return res.status(403).send('<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Access Denied</title><style>*{margin:0;padding:0;box-sizing:border-box}body{font-family:system-ui,sans-serif;background:#F5F0E8;min-height:100vh;display:flex;align-items:center;justify-content:center;color:#0F2167}.card{background:#fff;border:2px solid #0F2167;border-radius:20px;padding:40px;text-align:center;max-width:400px;box-shadow:4px 5px 0 rgba(15,33,103,.1)}h1{font-size:1.5rem;margin-bottom:8px}p{color:#4A5A8C;font-size:.9rem}</style></head><body><div class="card"><h1>Access Denied</h1><p>This dashboard requires a valid access link. Please use the link provided by your admin.</p></div></body></html>');
  }
  res.sendFile(path.join(__dirname, '..', 'public', 'owner.html'));
});
app.get('/kitchen/:slug', (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).send('Not found');
  const key = req.query.key;
  if (restaurant.kitchenAccessKey && key !== restaurant.kitchenAccessKey) {
    return res.status(403).send('<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Access Denied</title><style>*{margin:0;padding:0;box-sizing:border-box}body{font-family:system-ui,sans-serif;background:#F5F0E8;min-height:100vh;display:flex;align-items:center;justify-content:center;color:#0F2167}.card{background:#fff;border:2px solid #0F2167;border-radius:20px;padding:40px;text-align:center;max-width:400px;box-shadow:4px 5px 0 rgba(15,33,103,.1)}h1{font-size:1.5rem;margin-bottom:8px}p{color:#4A5A8C;font-size:.9rem}</style></head><body><div class="card"><h1>Access Denied</h1><p>This kitchen display requires a valid access link. Please use the link provided by your admin.</p></div></body></html>');
  }
  res.sendFile(path.join(__dirname, '..', 'public', 'kitchen.html'));
});
app.get('/order/:slug', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

app.get('/api/restaurant/:slug', (req, res) => {
  const restaurant = db.getRestaurantBySlug(req.params.slug);
  if (!restaurant) return res.status(404).json({ error: 'Not found' });
  res.json(sanitizeRestaurant(restaurant));
});

// ── Error handler ──
app.use((err, req, res, next) => {
  console.error('Server error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

// ── Leads (contact form) ──
app.post('/api/leads', (req, res) => {
  const { name, restaurant, phone, email, address, plan, tables, message } = req.body;
  if (!name || !restaurant || !phone) {
    return res.status(400).json({ error: 'Name, restaurant, and phone are required' });
  }
  const lead = { id: require('uuid').v4(), name, restaurant, phone, email, address, plan, tables, message, createdAt: new Date().toISOString(), status: 'new' };
  const data = db.readData();
  if (!data.leads) data.leads = [];
  data.leads.push(lead);
  db.writeData(data);
  res.json({ success: true });
});

app.get('/api/admin/leads', verifyToken, requireAdmin, (req, res) => {
  const data = db.readData();
  res.json({ leads: (data.leads || []).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)) });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  ensureDemoRestaurant();
  console.log(`\nQRWaiter Platform running on port ${PORT}`);
  console.log(`  Landing:      http://localhost:${PORT}/`);
  console.log(`  Simulator:    http://localhost:${PORT}/order/burgerbot`);
  console.log(`  Kitchen:      http://localhost:${PORT}/kitchen/burgerbot`);
  console.log(`  Owner:        http://localhost:${PORT}/owner/burgerbot`);
  console.log(`  Admin:        http://localhost:${PORT}/admin`);
  console.log(`  Table QR:     http://localhost:${PORT}/table/burgerbot/1`);
  console.log(`  QR Image:     http://localhost:${PORT}/api/qr/burgerbot/1/image`);
  console.log(`\n  Owner login:  slug=burgerbot, password=demo123`);
  console.log(`  Admin login:  password=superadmin`);
  console.log(`  Review:       http://localhost:${PORT}/review/burgerbot`);
  console.log(`  Stripe:       ${stripeClient ? 'Connected' : 'Not configured (using simulated payments)'}\n`);
});
