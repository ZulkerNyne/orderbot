const https = require('https');

async function sendMessage(to, text, restaurant) {
  const token = restaurant?.whatsappToken || process.env.WHATSAPP_TOKEN;
  const phoneId = restaurant?.whatsappPhoneId || process.env.WHATSAPP_PHONE_NUMBER_ID;

  if (!token || !phoneId) {
    console.log(`[WhatsApp → ${to}]: ${text.substring(0, 100)}...`);
    return { simulated: true };
  }

  const data = JSON.stringify({
    messaging_product: 'whatsapp',
    to,
    type: 'text',
    text: { body: text }
  });

  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'graph.facebook.com',
      path: `/v18.0/${phoneId}/messages`,
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Content-Length': data.length
      }
    }, res => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        try { resolve(JSON.parse(body)); }
        catch { resolve({ raw: body }); }
      });
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

function extractMessage(body) {
  try {
    const entry = body.entry?.[0];
    const changes = entry?.changes?.[0];
    const value = changes?.value;
    const message = value?.messages?.[0];
    if (!message) return null;
    return {
      from: message.from,
      to: value.metadata?.display_phone_number || '',
      text: message.text?.body || '',
      type: message.type,
      timestamp: message.timestamp,
      messageId: message.id,
      name: value.contacts?.[0]?.profile?.name || null
    };
  } catch {
    return null;
  }
}

module.exports = { sendMessage, extractMessage };
