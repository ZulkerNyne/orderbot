const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');

const DB_PATH = path.join(__dirname, '..', 'data');
if (!fs.existsSync(DB_PATH)) fs.mkdirSync(DB_PATH, { recursive: true });

function readFile(name) {
  const p = path.join(DB_PATH, name);
  if (!fs.existsSync(p)) return [];
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}
function writeFile(name, data) {
  fs.writeFileSync(path.join(DB_PATH, name), JSON.stringify(data, null, 2));
}

// ── Restaurants (tenants) ──
function getAllRestaurants() { return readFile('restaurants.json'); }

function getRestaurant(id) {
  return getAllRestaurants().find(r => r.id === id);
}

function getRestaurantBySlug(slug) {
  const r = getAllRestaurants().find(r => r.slug === slug);
  if (r && !r.kitchenAccessKey) {
    r.kitchenAccessKey = crypto.randomBytes(6).toString('hex');
    r.ownerAccessKey = crypto.randomBytes(6).toString('hex');
    updateRestaurant(r.id, { kitchenAccessKey: r.kitchenAccessKey, ownerAccessKey: r.ownerAccessKey });
  }
  return r;
}

function getRestaurantByPhone(whatsappNumber) {
  return getAllRestaurants().find(r => r.whatsappNumber === whatsappNumber);
}

function createRestaurant(data) {
  const restaurants = getAllRestaurants();
  const restaurant = {
    id: uuidv4(),
    slug: data.slug || data.name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    name: data.name,
    ownerName: data.ownerName || '',
    ownerEmail: data.ownerEmail || '',
    ownerPhone: data.ownerPhone || '',
    ownerPassword: data.ownerPassword || 'admin123',
    kitchenPin: data.kitchenPin || '1234',
    whatsappNumber: data.whatsappNumber || '',
    whatsappToken: data.whatsappToken || '',
    whatsappPhoneId: data.whatsappPhoneId || '',
    stripeCustomerId: data.stripeCustomerId || '',
    subscriptionPlan: data.subscriptionPlan || 'basic',
    subscriptionStatus: 'active',
    googleReviewUrl: data.googleReviewUrl || '',
    welcomeMessage: data.welcomeMessage || `Welcome to *${data.name}*! 🎉`,
    currency: data.currency || '$',
    estimatedPrepTime: data.estimatedPrepTime || 20,
    deliveryEnabled: data.deliveryEnabled !== false,
    pickupEnabled: data.pickupEnabled !== false,
    primaryColor: data.primaryColor || '#25d366',
    logo: data.logo || '🍔',
    address: data.address || '',
    businessHours: data.businessHours || '9:00 AM - 10:00 PM',
    kitchenAccessKey: data.kitchenAccessKey || crypto.randomBytes(6).toString('hex'),
    ownerAccessKey: data.ownerAccessKey || crypto.randomBytes(6).toString('hex'),
    active: true,
    createdAt: new Date().toISOString(),
    tables: data.tables || 10,
  };
  restaurants.push(restaurant);
  writeFile('restaurants.json', restaurants);
  initRestaurantMenu(restaurant.id, data.name);
  return restaurant;
}

function updateRestaurant(id, data) {
  const restaurants = getAllRestaurants();
  const idx = restaurants.findIndex(r => r.id === id);
  if (idx < 0) return null;
  Object.assign(restaurants[idx], data);
  writeFile('restaurants.json', restaurants);
  return restaurants[idx];
}

function deleteRestaurant(id) {
  const restaurants = getAllRestaurants();
  writeFile('restaurants.json', restaurants.filter(r => r.id !== id));
}

// ── Menus (per restaurant) ──
function getMenu(restaurantId) {
  const menus = readFile('menus.json');
  const menu = menus.find(m => m.restaurantId === restaurantId);
  return menu || { restaurantId, categories: [] };
}

function updateMenu(restaurantId, categories) {
  const menus = readFile('menus.json');
  const idx = menus.findIndex(m => m.restaurantId === restaurantId);
  if (idx >= 0) {
    menus[idx].categories = categories;
  } else {
    menus.push({ restaurantId, categories });
  }
  writeFile('menus.json', menus);
}

function initRestaurantMenu(restaurantId, name) {
  const defaultCategories = [
    {
      name: 'Main Course', emoji: '🍽️', items: [
        { id: `${restaurantId}-item-1`, name: 'Sample Item 1', price: 9.99, description: 'Edit this in your dashboard', available: true },
        { id: `${restaurantId}-item-2`, name: 'Sample Item 2', price: 7.99, description: 'Edit this in your dashboard', available: true },
      ]
    },
    {
      name: 'Drinks', emoji: '🥤', items: [
        { id: `${restaurantId}-item-3`, name: 'Sample Drink', price: 2.99, description: 'Edit this in your dashboard', available: true },
      ]
    },
  ];
  updateMenu(restaurantId, defaultCategories);
}

function getMenuItem(restaurantId, itemId) {
  const menu = getMenu(restaurantId);
  for (const cat of menu.categories) {
    const item = cat.items.find(i => i.id === itemId);
    if (item) return { ...item, category: cat.name };
  }
  return null;
}

// ── Customers ──
function getCustomer(restaurantId, phone) {
  const customers = readFile('customers.json');
  return customers.find(c => c.restaurantId === restaurantId && c.phone === phone);
}

function upsertCustomer(restaurantId, phone, data = {}) {
  const customers = readFile('customers.json');
  let customer = customers.find(c => c.restaurantId === restaurantId && c.phone === phone);
  if (customer) {
    Object.assign(customer, data);
  } else {
    customer = { id: uuidv4(), restaurantId, phone, name: null, address: null, orderCount: 0, ...data };
    customers.push(customer);
  }
  writeFile('customers.json', customers);
  return customer;
}

function getRestaurantCustomers(restaurantId) {
  return readFile('customers.json').filter(c => c.restaurantId === restaurantId);
}

// ── Carts ──
function getCart(restaurantId, phone) {
  const carts = readFile('carts.json');
  return carts.find(c => c.restaurantId === restaurantId && c.phone === phone) || { restaurantId, phone, items: [], specialInstructions: [], tableNumber: null };
}

function updateCart(restaurantId, phone, cart) {
  const carts = readFile('carts.json');
  cart.restaurantId = restaurantId;
  cart.phone = phone;
  const idx = carts.findIndex(c => c.restaurantId === restaurantId && c.phone === phone);
  if (idx >= 0) carts[idx] = cart;
  else carts.push(cart);
  writeFile('carts.json', carts);
  return cart;
}

function clearCart(restaurantId, phone) {
  const carts = readFile('carts.json');
  writeFile('carts.json', carts.filter(c => !(c.restaurantId === restaurantId && c.phone === phone)));
}

function addToCart(restaurantId, phone, itemId, qty = 1) {
  const cart = getCart(restaurantId, phone);
  const existing = cart.items.find(i => i.itemId === itemId);
  if (existing) {
    existing.qty += qty;
  } else {
    const menuItem = getMenuItem(restaurantId, itemId);
    if (!menuItem) return null;
    cart.items.push({ itemId, name: menuItem.name, price: menuItem.price, qty });
  }
  return updateCart(restaurantId, phone, cart);
}

function getCartTotal(cart) {
  return cart.items.reduce((sum, i) => sum + i.price * i.qty, 0);
}

// ── Orders ──
function createOrder(restaurantId, phone, cart, deliveryType, address, paymentMethod, tableNumber) {
  const orders = readFile('orders.json');
  const restaurant = getRestaurant(restaurantId);
  const order = {
    id: uuidv4(),
    shortId: `ORD-${Math.random().toString(36).substring(2, 8).toUpperCase()}`,
    restaurantId,
    phone,
    items: cart.items,
    specialInstructions: cart.specialInstructions || [],
    subtotal: getCartTotal(cart),
    deliveryType,
    tableNumber: tableNumber || cart.tableNumber || null,
    address: address || null,
    paymentMethod,
    status: 'confirmed',
    statusHistory: [{ status: 'confirmed', time: new Date().toISOString() }],
    estimatedMinutes: (restaurant?.estimatedPrepTime || 20) + Math.floor(Math.random() * 10),
    createdAt: new Date().toISOString(),
    paid: paymentMethod === 'cash' ? false : true,
  };
  orders.push(order);
  writeFile('orders.json', orders);
  clearCart(restaurantId, phone);

  const customer = getCustomer(restaurantId, phone);
  if (customer) {
    upsertCustomer(restaurantId, phone, { orderCount: (customer.orderCount || 0) + 1 });
  }
  return order;
}

function getOrder(orderId) {
  return readFile('orders.json').find(o => o.id === orderId || o.shortId === orderId);
}

function getOrdersByPhone(restaurantId, phone) {
  return readFile('orders.json')
    .filter(o => o.restaurantId === restaurantId && o.phone === phone)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

function getRestaurantOrders(restaurantId) {
  return readFile('orders.json')
    .filter(o => o.restaurantId === restaurantId)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

function getAllOrders() {
  return readFile('orders.json').sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

function updateOrderStatus(orderId, status) {
  const orders = readFile('orders.json');
  const order = orders.find(o => o.id === orderId || o.shortId === orderId);
  if (!order) return null;
  order.status = status;
  order.statusHistory.push({ status, time: new Date().toISOString() });
  writeFile('orders.json', orders);
  return order;
}

function getRestaurantStats(restaurantId) {
  const orders = getRestaurantOrders(restaurantId);
  const today = new Date().toISOString().slice(0, 10);
  const todayOrders = orders.filter(o => o.createdAt.startsWith(today));
  const customers = getRestaurantCustomers(restaurantId);
  return {
    totalOrders: orders.length,
    todayOrders: todayOrders.length,
    todayRevenue: todayOrders.reduce((s, o) => s + o.subtotal, 0),
    totalRevenue: orders.reduce((s, o) => s + o.subtotal, 0),
    totalCustomers: customers.length,
    avgOrderValue: orders.length ? orders.reduce((s, o) => s + o.subtotal, 0) / orders.length : 0,
  };
}

// ── Conversations ──
function getConversation(restaurantId, phone) {
  const convos = readFile('conversations.json');
  return convos.find(c => c.restaurantId === restaurantId && c.phone === phone) || {
    restaurantId, phone, state: 'idle', context: {}, history: [], humanHandoff: false
  };
}

function updateConversation(restaurantId, phone, data) {
  const convos = readFile('conversations.json');
  const idx = convos.findIndex(c => c.restaurantId === restaurantId && c.phone === phone);
  const convo = idx >= 0 ? convos[idx] : { restaurantId, phone, state: 'idle', context: {}, history: [], humanHandoff: false };
  Object.assign(convo, data);
  if (idx >= 0) convos[idx] = convo;
  else convos.push(convo);
  writeFile('conversations.json', convos);
  return convo;
}

// ── Reviews ──
function createReview(restaurantId, data) {
  const reviews = readFile('reviews.json');
  const review = {
    id: uuidv4(),
    restaurantId,
    orderId: data.orderId || null,
    phone: data.phone || null,
    name: data.name || 'Customer',
    rating: data.rating,
    comment: data.comment || '',
    reply: null,
    createdAt: new Date().toISOString(),
  };
  reviews.push(review);
  writeFile('reviews.json', reviews);
  return review;
}

function getRestaurantReviews(restaurantId) {
  return readFile('reviews.json')
    .filter(r => r.restaurantId === restaurantId)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

function replyToReview(reviewId, reply) {
  const reviews = readFile('reviews.json');
  const review = reviews.find(r => r.id === reviewId);
  if (!review) return null;
  review.reply = reply;
  review.repliedAt = new Date().toISOString();
  writeFile('reviews.json', reviews);
  return review;
}

function getReviewStats(restaurantId) {
  const reviews = getRestaurantReviews(restaurantId);
  if (!reviews.length) return { total: 0, average: 0, distribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } };
  const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  reviews.forEach(r => distribution[r.rating] = (distribution[r.rating] || 0) + 1);
  return {
    total: reviews.length,
    average: reviews.reduce((s, r) => s + r.rating, 0) / reviews.length,
    distribution,
  };
}

// ── Platform admin ──
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'superadmin';
function verifyAdmin(password) { return password === ADMIN_PASSWORD; }

function getPlatformStats() {
  const restaurants = getAllRestaurants();
  const orders = readFile('orders.json');
  const today = new Date().toISOString().slice(0, 10);
  const todayOrders = orders.filter(o => o.createdAt.startsWith(today));
  return {
    totalRestaurants: restaurants.length,
    activeRestaurants: restaurants.filter(r => r.active).length,
    totalOrders: orders.length,
    todayOrders: todayOrders.length,
    totalRevenue: orders.reduce((s, o) => s + o.subtotal, 0),
    monthlyRecurring: restaurants.filter(r => r.subscriptionStatus === 'active').length * 99,
  };
}

module.exports = {
  getAllRestaurants, getRestaurant, getRestaurantBySlug, getRestaurantByPhone,
  createRestaurant, updateRestaurant, deleteRestaurant,
  getMenu, updateMenu, getMenuItem,
  getCustomer, upsertCustomer, getRestaurantCustomers,
  getCart, updateCart, clearCart, addToCart, getCartTotal,
  createOrder, getOrder, getOrdersByPhone, getRestaurantOrders, getAllOrders, updateOrderStatus,
  getRestaurantStats, getConversation, updateConversation,
  createReview, getRestaurantReviews, replyToReview, getReviewStats,
  verifyAdmin, getPlatformStats,
};
