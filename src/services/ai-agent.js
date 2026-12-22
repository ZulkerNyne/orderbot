const db = require('../db');

function formatPrice(p, currency) { return `${currency || '$'}${p.toFixed(2)}`; }

function buildMenuCategoryList(restaurant) {
  const menu = db.getMenu(restaurant.id);
  let msg = `📋 *${restaurant.name} Menu*\n\nPick a category:\n\n`;
  menu.categories.forEach((cat, i) => {
    msg += `*${i + 1}.* ${cat.emoji} ${cat.name}\n`;
  });
  msg += `\nType the number or name of a category.`;
  return msg;
}

function buildCategoryItems(restaurant, categoryName) {
  const menu = db.getMenu(restaurant.id);
  const cat = menu.categories.find(c => c.name.toLowerCase() === categoryName.toLowerCase());
  if (!cat) return null;
  const available = cat.items.filter(i => i.available !== false);
  let msg = `${cat.emoji} *${cat.name}*\n\n`;
  available.forEach((item, i) => {
    msg += `*${i + 1}.* ${item.name} — ${formatPrice(item.price, restaurant.currency)}\n_${item.description}_\n\n`;
  });
  msg += `Type the item number or name to add it.`;
  return { msg, items: available };
}

function buildCartSummary(restaurant, phone) {
  const cart = db.getCart(restaurant.id, phone);
  if (!cart.items.length) return `🛒 Your cart is empty. Type *menu* to browse.`;
  let msg = `🛒 *Your Cart*\n\n`;
  cart.items.forEach((item, i) => {
    msg += `${i + 1}. ${item.name} x${item.qty} — ${formatPrice(item.price * item.qty, restaurant.currency)}\n`;
  });
  if (cart.specialInstructions?.length) {
    msg += `\n📝 _${cart.specialInstructions.join(', ')}_\n`;
  }
  msg += `\n*Total: ${formatPrice(db.getCartTotal(cart), restaurant.currency)}*\n`;
  msg += `\nReply:\n• *Add more* — keep browsing\n• *Place order* — checkout\n• *Clear cart* — start over`;
  return msg;
}

function buildOrderConfirmation(restaurant, order) {
  let msg = `✅ *Order Confirmed!*\n\n`;
  msg += `📋 Order: *${order.shortId}*\n`;
  if (order.tableNumber) msg += `🪑 Table: *${order.tableNumber}*\n`;
  msg += `\n*Items:*\n`;
  order.items.forEach(item => {
    msg += `• ${item.name} x${item.qty} — ${formatPrice(item.price * item.qty, restaurant.currency)}\n`;
  });
  if (order.specialInstructions.length) {
    msg += `\n📝 Special: _${order.specialInstructions.join(', ')}_\n`;
  }
  msg += `\n💰 Total: *${formatPrice(order.subtotal, restaurant.currency)}*`;
  if (order.tableNumber) {
    msg += `\n🪑 Dine-in at Table ${order.tableNumber}`;
  } else {
    msg += `\n🚚 ${order.deliveryType === 'delivery' ? 'Delivery' : 'Pickup'}`;
    if (order.address) msg += ` to: ${order.address}`;
  }
  msg += `\n💳 ${order.paymentMethod === 'card' ? 'Paid by card' : 'Cash'}`;
  msg += `\n\n⏱ Estimated ready in *${order.estimatedMinutes} minutes*`;
  msg += `\n\nI'll keep you updated! 🙌`;
  return msg;
}

function buildUpsellMessage(restaurant, cart) {
  const menu = db.getMenu(restaurant.id);
  const hasDrink = cart.items.some(i => {
    for (const cat of menu.categories) {
      if (cat.name.toLowerCase().includes('drink') && cat.items.some(ci => ci.id === i.itemId)) return true;
    }
    return false;
  });
  const hasSide = cart.items.some(i => {
    for (const cat of menu.categories) {
      if (cat.name.toLowerCase().includes('side') && cat.items.some(ci => ci.id === i.itemId)) return true;
    }
    return false;
  });

  if (!hasDrink && !hasSide) {
    const drinkCat = menu.categories.find(c => c.name.toLowerCase().includes('drink'));
    const sideCat = menu.categories.find(c => c.name.toLowerCase().includes('side'));
    if (drinkCat && sideCat) {
      const cheapDrink = drinkCat.items.filter(i => i.available !== false).sort((a, b) => a.price - b.price)[0];
      const cheapSide = sideCat.items.filter(i => i.available !== false).sort((a, b) => a.price - b.price)[0];
      if (cheapDrink && cheapSide) {
        const combo = cheapSide.price + cheapDrink.price;
        return {
          msg: `🍟🥤 *Add ${cheapSide.name} + ${cheapDrink.name} for just ${formatPrice(combo, restaurant.currency)}?*\n\nType *yes* to add, or *no thanks* to skip.`,
          sideId: cheapSide.id,
          drinkId: cheapDrink.id,
        };
      }
    }
  }
  return null;
}

function matchCategory(restaurantId, input) {
  const menu = db.getMenu(restaurantId);
  const lower = input.toLowerCase().trim();
  const num = parseInt(lower);
  if (num >= 1 && num <= menu.categories.length) return menu.categories[num - 1];
  return menu.categories.find(c =>
    c.name.toLowerCase().includes(lower) || lower.includes(c.name.toLowerCase())
  );
}

function matchMenuItem(input, items) {
  const lower = input.toLowerCase().trim();
  const match = lower.match(/^(\d+)/);
  if (match) {
    const idx = parseInt(match[1]) - 1;
    if (idx >= 0 && idx < items.length) return items[idx];
  }
  return items.find(i => i.name.toLowerCase().includes(lower) || lower.includes(i.name.toLowerCase()));
}

function parseQuantity(input) {
  const match = input.match(/(\d+)/);
  return match ? parseInt(match[1]) : 1;
}

function processMessage(restaurant, phone, text) {
  const input = text.trim();
  const lower = input.toLowerCase();
  const convo = db.getConversation(restaurant.id, phone);

  // ── Human handoff ──
  if (convo.humanHandoff) {
    if (lower === 'back' || lower === 'exit' || lower === 'done') {
      db.updateConversation(restaurant.id, phone, { humanHandoff: false, state: 'idle' });
      return [{ text: `You're back with me! 🤖\n\nWhat would you like to do?\n\n1. 📋 View menu\n2. 📦 Track my order\n3. 👤 Talk to team` }];
    }
    return [{ text: null, humanHandoff: true, originalMessage: input }];
  }

  // ── Greetings ──
  if (lower === 'hi' || lower === 'hello' || lower === 'hey' || lower === 'start' || lower === 'hola') {
    const customer = db.getCustomer(restaurant.id, phone);
    const greeting = customer?.name
      ? `Welcome back, ${customer.name}! 👋`
      : (restaurant.welcomeMessage || `Welcome to *${restaurant.name}*! 🎉`);
    db.updateConversation(restaurant.id, phone, { state: 'main_menu', context: {} });
    db.upsertCustomer(restaurant.id, phone);
    return [{
      text: `${greeting}\n\nWhat would you like to do?\n\n*1.* 📋 View menu\n*2.* 📦 Track my order\n*3.* 👤 Talk to team\n\nJust type the number or tap an option!`
    }];
  }

  // ── Table scan: auto-sets table ──
  const tableMatch = lower.match(/^table\s*(\d+)$/);
  if (tableMatch) {
    const tableNum = tableMatch[1];
    const cart = db.getCart(restaurant.id, phone);
    cart.tableNumber = tableNum;
    db.updateCart(restaurant.id, phone, cart);
    const customer = db.getCustomer(restaurant.id, phone);
    const greeting = customer?.name
      ? `Welcome back, ${customer.name}! 👋`
      : (restaurant.welcomeMessage || `Welcome to *${restaurant.name}*! 🎉`);
    db.updateConversation(restaurant.id, phone, { state: 'main_menu', context: { tableNumber: tableNum } });
    db.upsertCustomer(restaurant.id, phone);
    return [{
      text: `${greeting}\n\n🪑 *Table ${tableNum}*\n\nWhat would you like to do?\n\n*1.* 📋 View menu\n*2.* 📦 Track my order\n*3.* 👤 Talk to team`
    }];
  }

  // ── Idle → show welcome ──
  if (convo.state === 'idle') {
    const customer = db.getCustomer(restaurant.id, phone);
    const greeting = customer?.name
      ? `Welcome back, ${customer.name}! 👋`
      : (restaurant.welcomeMessage || `Welcome to *${restaurant.name}*! 🎉`);
    db.updateConversation(restaurant.id, phone, { state: 'main_menu', context: convo.context || {} });
    db.upsertCustomer(restaurant.id, phone);
    return [{
      text: `${greeting}\n\nWhat would you like to do?\n\n*1.* 📋 View menu\n*2.* 📦 Track my order\n*3.* 👤 Talk to team`
    }];
  }

  // ── Main menu ──
  if (convo.state === 'main_menu') {
    if (lower.includes('track') || lower === '2') {
      const orders = db.getOrdersByPhone(restaurant.id, phone);
      if (!orders.length) return [{ text: `You don't have any orders yet. Type *menu* to get started! 🍔` }];
      const latest = orders[0];
      const emojis = { confirmed: '✅', preparing: '👨‍🍳', ready: '🟢', out_for_delivery: '🛵', delivered: '📦', picked_up: '📦' };
      return [{ text: `📦 *Order ${latest.shortId}*\n\n${emojis[latest.status] || '📋'} Status: *${latest.status.replace(/_/g, ' ').toUpperCase()}*\n⏱ Estimated: ${latest.estimatedMinutes} min\n\nType *menu* to order again.` }];
    }
    if (lower.includes('talk') || lower.includes('team') || lower.includes('human') || lower === '3') {
      db.updateConversation(restaurant.id, phone, { state: 'main_menu', humanHandoff: true });
      return [{ text: `👤 *Connecting you to our team...*\n\nA team member will reply shortly! Type *back* anytime to return to the bot.`, humanHandoff: true, originalMessage: 'Customer requested to talk to team' }];
    }
    db.updateConversation(restaurant.id, phone, { state: 'viewing_categories', context: convo.context || {} });
    return [{ text: buildMenuCategoryList(restaurant) }];
  }

  // ── Category browsing ──
  if (convo.state === 'viewing_categories') {
    const cat = matchCategory(restaurant.id, input);
    if (cat) {
      const result = buildCategoryItems(restaurant, cat.name);
      if (!result) return [{ text: `That category is empty right now. Try another!` }];
      db.updateConversation(restaurant.id, phone, { state: 'viewing_items', context: { ...convo.context, currentCategory: cat.name, items: result.items } });
      return [{ text: result.msg }];
    }
    return [{ text: `I didn't catch that. ${buildMenuCategoryList(restaurant)}` }];
  }

  // ── Item selection ──
  if (convo.state === 'viewing_items') {
    if (lower === 'back') {
      db.updateConversation(restaurant.id, phone, { state: 'viewing_categories', context: convo.context });
      return [{ text: buildMenuCategoryList(restaurant) }];
    }
    const item = matchMenuItem(input, convo.context.items || []);
    if (item) {
      db.updateConversation(restaurant.id, phone, { state: 'choosing_quantity', context: { ...convo.context, selectedItem: item } });
      return [{ text: `Great choice! *${item.name}* — ${formatPrice(item.price, restaurant.currency)}\n\nHow many would you like? (Type a number)` }];
    }
    return [{ text: `Hmm, I don't see that item. Try a number from the list, or type *back*.` }];
  }

  // ── Quantity ──
  if (convo.state === 'choosing_quantity') {
    const qty = parseQuantity(input);
    const item = convo.context.selectedItem;
    db.addToCart(restaurant.id, phone, item.id, qty);
    db.updateConversation(restaurant.id, phone, { state: 'post_add', context: convo.context });
    return [{ text: `✅ Added *${qty}x ${item.name}* to your cart!\n\n${buildCartSummary(restaurant, phone)}` }];
  }

  // ── Post-add ──
  if (convo.state === 'post_add') {
    if (lower.includes('add more') || lower.includes('add') || lower.includes('more') || lower.includes('browse') || lower === 'menu') {
      db.updateConversation(restaurant.id, phone, { state: 'viewing_categories', context: convo.context });
      return [{ text: buildMenuCategoryList(restaurant) }];
    }
    if (lower.includes('place order') || lower.includes('checkout') || lower.includes('order') || lower.includes('done')) {
      const cart = db.getCart(restaurant.id, phone);
      const upsell = buildUpsellMessage(restaurant, cart);
      if (upsell && !convo.context.upsellShown) {
        db.updateConversation(restaurant.id, phone, { state: 'upsell', context: { ...convo.context, upsellShown: true, upsellSideId: upsell.sideId, upsellDrinkId: upsell.drinkId } });
        return [{ text: upsell.msg }];
      }
      db.updateConversation(restaurant.id, phone, { state: 'special_instructions', context: convo.context });
      return [{ text: `📝 Any special instructions? (e.g., "no onion", "extra cheese")\n\nType your preferences or *none*.` }];
    }
    if (lower.includes('clear')) {
      db.clearCart(restaurant.id, phone);
      db.updateConversation(restaurant.id, phone, { state: 'viewing_categories', context: convo.context });
      return [{ text: `🗑 Cart cleared!\n\n${buildMenuCategoryList(restaurant)}` }];
    }
    return [{ text: buildCartSummary(restaurant, phone) }];
  }

  // ── Upsell ──
  if (convo.state === 'upsell') {
    if (lower.includes('yes') || lower.includes('sure') || lower.includes('ok') || lower.includes('add')) {
      if (convo.context.upsellSideId) db.addToCart(restaurant.id, phone, convo.context.upsellSideId, 1);
      if (convo.context.upsellDrinkId) db.addToCart(restaurant.id, phone, convo.context.upsellDrinkId, 1);

      const instructions = [];
      if (lower.includes('no onion')) instructions.push('No onion');
      if (lower.includes('no pickle')) instructions.push('No pickle');
      const extras = lower.match(/extra\s+\w+/gi);
      if (extras) instructions.push(...extras.map(e => e.charAt(0).toUpperCase() + e.slice(1)));

      let msg = `🎉 Added to your cart!\n\n`;

      if (instructions.length) {
        const cart = db.getCart(restaurant.id, phone);
        cart.specialInstructions = [...new Set([...(cart.specialInstructions || []), ...instructions])];
        db.updateCart(restaurant.id, phone, cart);
        msg += `📝 Noted: _${instructions.join(', ')}_\n\n✅ Got it!\n\n`;
        // Skip straight to delivery if table dine-in
        if (convo.context.tableNumber) {
          const cart2 = db.getCart(restaurant.id, phone);
          const order = db.createOrder(restaurant.id, phone, cart2, 'dine_in', null, 'cash', convo.context.tableNumber);
          db.updateConversation(restaurant.id, phone, { state: 'order_active', context: { ...convo.context, orderId: order.id } });
          return [{ text: msg + buildOrderConfirmation(restaurant, order), order, kitchenAlert: true }];
        }
        db.updateConversation(restaurant.id, phone, { state: 'delivery_choice', context: convo.context });
        msg += `🚚 *Delivery* or 🏃 *Pickup*?`;
        return [{ text: msg }];
      }

      db.updateConversation(restaurant.id, phone, { state: 'special_instructions', context: convo.context });
      msg += `📝 Any special instructions? (e.g., "no onion", "extra cheese")\n\nType your preferences or *none*.`;
      return [{ text: msg }];
    }
    if (lower.includes('no') || lower.includes('skip') || lower.includes('nah')) {
      db.updateConversation(restaurant.id, phone, { state: 'special_instructions', context: convo.context });
      return [{ text: `No worries! 👌\n\n📝 Any special instructions?\n\nType your preferences or *none*.` }];
    }
    return [{ text: `Type *yes* to add, or *no thanks* to skip.` }];
  }

  // ── Special instructions ──
  if (convo.state === 'special_instructions') {
    if (lower !== 'none' && lower !== 'no' && lower !== 'nope' && lower !== 'skip') {
      const cart = db.getCart(restaurant.id, phone);
      cart.specialInstructions = [...(cart.specialInstructions || []), input];
      db.updateCart(restaurant.id, phone, cart);
    }
    const ack = (lower === 'none' || lower === 'no' || lower === 'skip') ? '' : `📝 Noted: _${input}_\n\n`;

    // If dine-in (from table QR), skip delivery choice
    if (convo.context.tableNumber) {
      const cart = db.getCart(restaurant.id, phone);
      let msg = `${ack}📋 *Order Review*\n\n`;
      cart.items.forEach(item => {
        msg += `• ${item.name} x${item.qty} — ${formatPrice(item.price * item.qty, restaurant.currency)}\n`;
      });
      if (cart.specialInstructions?.length) msg += `\n📝 _${cart.specialInstructions.join(', ')}_\n`;
      msg += `\n*Total: ${formatPrice(db.getCartTotal(cart), restaurant.currency)}*\n`;
      msg += `\n🪑 Dine-in at Table ${convo.context.tableNumber}\n`;
      msg += `\n💳 How would you like to pay?\n*1.* 💳 Card\n*2.* 💵 Cash`;
      db.updateConversation(restaurant.id, phone, { state: 'review_order', context: { ...convo.context, deliveryType: 'dine_in' } });
      return [{ text: msg }];
    }

    db.updateConversation(restaurant.id, phone, { state: 'delivery_choice', context: convo.context });
    let choices = [];
    if (restaurant.deliveryEnabled) choices.push('🚚 *Delivery*');
    if (restaurant.pickupEnabled) choices.push('🏃 *Pickup*');
    return [{ text: `${ack}${choices.join(' or ')}?` }];
  }

  // ── Delivery choice ──
  if (convo.state === 'delivery_choice') {
    if (lower.includes('deliver')) {
      db.updateConversation(restaurant.id, phone, { state: 'get_address', context: { ...convo.context, deliveryType: 'delivery' } });
      const customer = db.getCustomer(restaurant.id, phone);
      if (customer?.address) {
        return [{ text: `📍 Deliver to your saved address?\n*${customer.address}*\n\nType *yes* or enter a new address.` }];
      }
      return [{ text: `📍 What's the delivery address?` }];
    }
    if (lower.includes('pickup') || lower.includes('pick up') || lower.includes('collect')) {
      db.updateConversation(restaurant.id, phone, { state: 'review_order', context: { ...convo.context, deliveryType: 'pickup' } });
      const cart = db.getCart(restaurant.id, phone);
      let msg = `🏃 *Pickup it is!*\n\n📋 *Order Review*\n\n`;
      cart.items.forEach(item => { msg += `• ${item.name} x${item.qty} — ${formatPrice(item.price * item.qty, restaurant.currency)}\n`; });
      if (cart.specialInstructions?.length) msg += `\n📝 _${cart.specialInstructions.join(', ')}_\n`;
      msg += `\n*Total: ${formatPrice(db.getCartTotal(cart), restaurant.currency)}*\n`;
      msg += `\n💳 How would you like to pay?\n*1.* 💳 Card\n*2.* 💵 Cash`;
      return [{ text: msg }];
    }
    return [{ text: `Please choose:\n🚚 *Delivery* or 🏃 *Pickup*` }];
  }

  // ── Get address ──
  if (convo.state === 'get_address') {
    let address;
    const customer = db.getCustomer(restaurant.id, phone);
    if ((lower === 'yes' || lower === 'yeah') && customer?.address) {
      address = customer.address;
    } else {
      address = input;
      db.upsertCustomer(restaurant.id, phone, { address });
    }
    db.updateConversation(restaurant.id, phone, { state: 'review_order', context: { ...convo.context, deliveryType: 'delivery', address } });
    const cart = db.getCart(restaurant.id, phone);
    let msg = `📍 Delivering to: *${address}*\n\n📋 *Order Review*\n\n`;
    cart.items.forEach(item => { msg += `• ${item.name} x${item.qty} — ${formatPrice(item.price * item.qty, restaurant.currency)}\n`; });
    if (cart.specialInstructions?.length) msg += `\n📝 _${cart.specialInstructions.join(', ')}_\n`;
    msg += `\n*Total: ${formatPrice(db.getCartTotal(cart), restaurant.currency)}*\n`;
    msg += `\n💳 How would you like to pay?\n*1.* 💳 Card\n*2.* 💵 Cash on delivery`;
    return [{ text: msg }];
  }

  // ── Payment ──
  if (convo.state === 'review_order') {
    const cart = db.getCart(restaurant.id, phone);
    const { deliveryType, address, tableNumber } = convo.context;

    if (lower.includes('card') || lower === '1') {
      const total = db.getCartTotal(cart);
      db.updateConversation(restaurant.id, phone, { state: 'awaiting_payment', context: convo.context });
      const paymentUrl = `${process.env.BASE_URL || 'http://localhost:3000'}/pay/${restaurant.slug}?phone=${encodeURIComponent(phone)}&amount=${total.toFixed(2)}`;
      return [{ text: `💳 *Pay ${formatPrice(total, restaurant.currency)}*\n\nTap the link below to pay securely:\n${paymentUrl}\n\nI'll confirm once payment is complete! ⏳`, paymentUrl }];
    }
    if (lower.includes('cash') || lower === '2') {
      const order = db.createOrder(restaurant.id, phone, cart, deliveryType, address, 'cash', tableNumber);
      db.updateConversation(restaurant.id, phone, { state: 'order_active', context: { ...convo.context, orderId: order.id } });
      return [{ text: buildOrderConfirmation(restaurant, order), order, kitchenAlert: true }];
    }
    return [{ text: `💳 How would you like to pay?\n*1.* 💳 Card\n*2.* 💵 Cash` }];
  }

  // ── Awaiting payment ──
  if (convo.state === 'awaiting_payment') {
    return [{ text: `⏳ Still waiting for your payment. Use the link above, or type *cash* to pay cash instead.` }];
  }

  // ── Order active ──
  if (convo.state === 'order_active') {
    const order = db.getOrder(convo.context.orderId);
    if (!order) {
      db.updateConversation(restaurant.id, phone, { state: 'idle' });
      return [{ text: `Something went wrong. Type *hi* to start over.` }];
    }
    if (lower.includes('track') || lower.includes('status') || lower.includes('where')) {
      const emojis = { confirmed: '✅ Confirmed', preparing: '👨‍🍳 Being prepared', ready: '🟢 Ready!', out_for_delivery: '🛵 On the way!', delivered: '📦 Delivered', picked_up: '📦 Picked up' };
      return [{ text: `📦 *Order ${order.shortId}*\n\n${emojis[order.status] || order.status}\n\nEstimated: ${order.estimatedMinutes} min` }];
    }
    if (lower === 'menu' || lower.includes('new order')) {
      db.updateConversation(restaurant.id, phone, { state: 'viewing_categories', context: {} });
      return [{ text: buildMenuCategoryList(restaurant) }];
    }
    return [{ text: `Your order *${order.shortId}* is ${order.status.replace(/_/g, ' ')}.\n\nType *track* for updates or *menu* for a new order.` }];
  }

  // ── Fallback ──
  if (lower === 'cart') return [{ text: buildCartSummary(restaurant, phone) }];
  if (lower === 'menu') {
    db.updateConversation(restaurant.id, phone, { state: 'viewing_categories', context: convo.context || {} });
    return [{ text: buildMenuCategoryList(restaurant) }];
  }

  db.updateConversation(restaurant.id, phone, { state: 'idle' });
  return [{
    text: `Hey there! 👋 Welcome to *${restaurant.name}*!\n\nWhat would you like to do?\n\n*1.* 📋 View menu\n*2.* 📦 Track my order\n*3.* 👤 Talk to team`
  }];
}

function handlePaymentComplete(restaurant, phone) {
  const convo = db.getConversation(restaurant.id, phone);
  const cart = db.getCart(restaurant.id, phone);
  const { deliveryType, address, tableNumber } = convo.context;
  const order = db.createOrder(restaurant.id, phone, cart, deliveryType, address, 'card', tableNumber);
  db.updateConversation(restaurant.id, phone, { state: 'order_active', context: { ...convo.context, orderId: order.id } });
  return { text: buildOrderConfirmation(restaurant, order), order, kitchenAlert: true };
}

function buildStatusUpdateMessage(restaurant, order, newStatus) {
  const reviewLink = `/review/${restaurant.slug}?order=${order.shortId}`;
  const messages = {
    preparing: `👨‍🍳 *Update on ${order.shortId}*\n\nYour order is now being prepared! 🔥`,
    ready: order.tableNumber
      ? `🟢 *${order.shortId} is ready!*\n\nYour food is on its way to Table ${order.tableNumber}! 🍽️`
      : order.deliveryType === 'delivery'
        ? `🟢 *${order.shortId} is ready!*\n\nWaiting for the rider! 🛵`
        : `🟢 *${order.shortId} is ready!*\n\nReady for pickup! 🏃`,
    out_for_delivery: `🛵 *Rider is on the way!*\n\nYour order *${order.shortId}* is heading to you! 📍`,
    delivered: `📦 *Order ${order.shortId} delivered!*\n\nEnjoy your meal! 🎉\n\n⭐ Loved it? Leave us a review:\n${reviewLink}\n\nType *1* for a new order or *3* to talk to our team.`,
    picked_up: `📦 *Order ${order.shortId} picked up!*\n\nEnjoy! 🎉\n\n⭐ Leave us a review:\n${reviewLink}\n\nType *1* for a new order.`,
    served: `🍽️ *Order ${order.shortId} served!*\n\nEnjoy your meal at Table ${order.tableNumber}! 🎉\n\n⭐ How was it? Leave a review:\n${reviewLink}`,
  };
  return messages[newStatus] || `📋 Order ${order.shortId} updated: ${newStatus}`;
}

module.exports = { processMessage, handlePaymentComplete, buildStatusUpdateMessage };
