const BASE = process.env.BASE_URL || 'http://localhost:3000';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'Halal$Order99!';

async function run() {
  // 1. Login as admin
  console.log('Logging in as admin...');
  const loginRes = await fetch(`${BASE}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: ADMIN_PASSWORD })
  });
  if (!loginRes.ok) throw new Error('Admin login failed: ' + await loginRes.text());
  const { token } = await loginRes.json();
  const auth = { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` };

  // 2. Create restaurant
  console.log('Creating Haifa Coffee & Books...');
  const createRes = await fetch(`${BASE}/api/admin/restaurants`, {
    method: 'POST', headers: auth,
    body: JSON.stringify({
      name: 'Haifa Coffee & Books',
      slug: 'haifa',
      ownerName: '',
      ownerEmail: '',
      ownerPhone: '',
      ownerPassword: 'haifa2026',
      kitchenPin: '1234',
      logo: '☕',
      tables: 10,
      address: '',
      googleReviewUrl: ''
    })
  });
  if (!createRes.ok) {
    const err = await createRes.text();
    if (err.includes('slug is already taken')) {
      console.log('Restaurant already exists, updating menu...');
    } else {
      throw new Error('Create failed: ' + err);
    }
  } else {
    console.log('Restaurant created!');
  }

  // 3. Login as owner
  console.log('Logging in as owner...');
  const ownerLogin = await fetch(`${BASE}/api/owner/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ slug: 'haifa', password: 'haifa2026' })
  });
  if (!ownerLogin.ok) throw new Error('Owner login failed');
  const ownerToken = (await ownerLogin.json()).token;
  const ownerAuth = { 'Content-Type': 'application/json', 'Authorization': `Bearer ${ownerToken}` };

  // 4. Set menu
  console.log('Loading full menu...');
  const categories = [
    {
      name: 'Hot Drinks', emoji: '☕',
      items: [
        { id: 'h1', name: 'Espresso Plain - Single Shot', price: 1.99, description: '' },
        { id: 'h2', name: 'Espresso Plain - Double Shot', price: 3.49, description: '' },
        { id: 'h3', name: 'Americano', price: 3.99, description: '', sizes: [{ label: 'Regular', price: 3.99 }, { label: 'Large', price: 5.50 }] },
        { id: 'h4', name: 'Cappuccino', price: 4.50, description: '', sizes: [{ label: 'Regular', price: 4.50 }, { label: 'Large', price: 5.99 }] },
        { id: 'h5', name: 'Mocha', price: 4.99, description: '', sizes: [{ label: 'Regular', price: 4.99 }, { label: 'Large', price: 6.50 }] },
        { id: 'h6', name: 'White Chocolate Mocha', price: 4.99, description: '', sizes: [{ label: 'Regular', price: 4.99 }, { label: 'Large', price: 6.50 }] },
        { id: 'h7', name: 'Spanish Latte', price: 4.99, description: '', sizes: [{ label: 'Regular', price: 4.99 }, { label: 'Large', price: 6.50 }] },
        { id: 'h8', name: 'Latte', price: 4.50, description: '', sizes: [{ label: 'Regular', price: 4.50 }, { label: 'Large', price: 5.99 }], flavors: ['Caramel', 'Vanilla', 'Hazelnut', 'Swiss Chocolate', 'White Chocolate', 'Pistachio'] },
        { id: 'h9', name: 'Matcha Latte', price: 4.99, description: '', sizes: [{ label: 'Regular', price: 4.99 }, { label: 'Large', price: 6.50 }] },
        { id: 'h10', name: 'Chai Latte', price: 4.99, description: '', sizes: [{ label: 'Regular', price: 4.99 }, { label: 'Large', price: 6.50 }] },
      ]
    },
    {
      name: 'Iced Drinks', emoji: '🧊',
      items: [
        { id: 'i1', name: 'Iced Americano', price: 3.99, description: '', sizes: [{ label: 'Regular', price: 3.99 }, { label: 'Large', price: 5.50 }] },
        { id: 'i2', name: 'Iced Latte', price: 6.50, description: '', sizes: [{ label: 'Regular', price: 6.50 }, { label: 'Large', price: 8.25 }], flavors: ['Caramel', 'Vanilla', 'Hazelnut', 'Swiss Chocolate', 'White Chocolate', 'Pistachio'] },
        { id: 'i3', name: 'Speciality Iced Latte', price: 7.50, description: '', sizes: [{ label: 'Regular', price: 7.50 }, { label: 'Large', price: 9.45 }], flavors: ['Dubai Chocolate', 'Tiramisu', 'Cinnamon Bun', 'Cookie Butter', 'Spice Brown Sugar'] },
        { id: 'i4', name: 'Iced Matcha Latte', price: 7.25, description: '', sizes: [{ label: 'Regular', price: 7.25 }, { label: 'Large', price: 8.75 }] },
        { id: 'i5', name: 'Speciality Iced Matcha Latte', price: 8.25, description: '', sizes: [{ label: 'Regular', price: 8.25 }, { label: 'Large', price: 9.75 }], flavors: ['Strawberry', 'Mango', 'Coconut', 'White Chocolate', 'Blueberry', 'Banana', 'Rose'] },
        { id: 'i6', name: 'Iced Chai Latte', price: 6.50, description: '', sizes: [{ label: 'Regular', price: 6.50 }, { label: 'Large', price: 7.99 }] },
        { id: 'i7', name: 'Iced Spanish Latte', price: 6.50, description: '', sizes: [{ label: 'Regular', price: 6.50 }, { label: 'Large', price: 7.99 }] },
      ]
    },
    {
      name: 'Refreshers', emoji: '🍹',
      items: [
        { id: 'r1', name: 'Mint Mojito', price: 6.50, description: '' },
        { id: 'r2', name: 'Carbonated Refreshers', price: 6.75, description: '', sizes: [{ label: 'Regular', price: 6.75 }, { label: 'Large', price: 7.99 }], flavors: ['Mango', 'Strawberry', 'Mixed Berry'] },
        { id: 'r3', name: 'Lemonade Refreshers', price: 6.75, description: '', sizes: [{ label: 'Regular', price: 6.75 }, { label: 'Large', price: 7.99 }], flavors: ['Mango', 'Strawberry', 'Mixed Berry'] },
        { id: 'r4', name: 'Redbull Refreshers', price: 9.75, description: '', sizes: [{ label: 'Regular', price: 9.75 }, { label: 'Large', price: 10.99 }], flavors: ['Mango', 'Strawberry', 'Mixed Berry'] },
      ]
    },
    {
      name: 'Speciality Hot Teas', emoji: '🍵',
      items: [
        { id: 't1', name: 'Tea', price: 1.50, description: '', flavors: ['Green Tea', 'Earl Grey', 'Orange Pekoe', 'Peppermint', 'Chamomile', 'Lemon Ginger'] },
        { id: 't2', name: 'Karak Tea', price: 3.99, description: '' },
        { id: 't3', name: 'Kashmiri Tea', price: 3.99, description: '' },
      ]
    },
    {
      name: 'Sandwiches', emoji: '🥪',
      items: [
        { id: 's1', name: 'Caprese', price: 14.99, description: '' },
        { id: 's2', name: 'Pastrami', price: 15.50, description: '' },
        { id: 's3', name: 'Cold Cut Sammy', price: 15.50, description: '' },
        { id: 's4', name: 'BBQ Chicken', price: 15.50, description: '' },
      ]
    },
    {
      name: 'Bagels', emoji: '🥯',
      items: [
        { id: 'b1', name: 'Plain Bagel', price: 2.99, description: '' },
        { id: 'b2', name: 'Cheese Jalapeño Bagel', price: 3.99, description: '' },
        { id: 'b3', name: 'Everything Bagel', price: 3.99, description: '' },
        { id: 'b4', name: 'Veggie Delight', price: 6.99, description: '' },
        { id: 'b5', name: 'EggBite Bagels', price: 7.99, description: '' },
        { id: 'b6', name: 'Pastrami Bagel', price: 9.99, description: '' },
      ]
    },
    {
      name: 'Milk Cakes', emoji: '🍰',
      items: [
        { id: 'mc1', name: 'Coconut Milk Cake', price: 13.99, description: '' },
        { id: 'mc2', name: 'Biscoff Milk Cake', price: 15.50, description: '' },
        { id: 'mc3', name: 'Pistachio Milk Cake', price: 15.50, description: '' },
      ]
    },
    {
      name: 'Cookies', emoji: '🍪',
      items: [
        { id: 'ck1', name: 'Classic Cookie', price: 4.99, description: '' },
        { id: 'ck2', name: 'Speciality Cookie', price: 5.99, description: '' },
      ]
    },
    {
      name: 'Croissants', emoji: '🥐',
      items: [
        { id: 'cr1', name: 'Plain Croissant', price: 1.99, description: '' },
      ]
    },
    {
      name: 'Salad', emoji: '🥗',
      items: [
        { id: 'sa1', name: 'Caesar Salad', price: 7.50, description: 'Add chicken for $1.99', sizes: [{ label: 'Plain', price: 7.50 }, { label: '+ Chicken', price: 9.49 }] },
      ]
    },
  ];

  const menuRes = await fetch(`${BASE}/api/owner/haifa/menu`, {
    method: 'PUT', headers: ownerAuth,
    body: JSON.stringify({ categories })
  });
  if (!menuRes.ok) throw new Error('Menu update failed: ' + await menuRes.text());

  console.log('\n✓ Done! Haifa Coffee & Books is live.');
  console.log(`  Menu:    ${BASE}/menu/haifa`);
  console.log(`  Kitchen: ${BASE}/kitchen/haifa`);
  console.log(`  Owner:   ${BASE}/owner/haifa (password: haifa2026)`);
  console.log(`  Table 1: ${BASE}/table/haifa/1`);
  console.log(`\n  ${categories.reduce((n, c) => n + c.items.length, 0)} items across ${categories.length} categories loaded.`);
}

run().catch(e => { console.error('ERROR:', e.message); process.exit(1); });
