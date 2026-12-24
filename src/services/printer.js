const escpos = require('escpos');
const Network = require('escpos-network');

async function printOrderTicket(printerIp, order, restaurantName) {
  if (!printerIp) return { success: false, error: 'No printer configured' };

  return new Promise((resolve) => {
    const device = new Network(printerIp, 9100);
    const printer = new escpos.Printer(device);
    const timeout = setTimeout(() => {
      try { device.close(); } catch (e) {}
      resolve({ success: false, error: 'Printer timeout — check IP and connection' });
    }, 5000);

    device.open((err) => {
      if (err) {
        clearTimeout(timeout);
        resolve({ success: false, error: `Cannot connect to printer at ${printerIp}` });
        return;
      }

      try {
        const isPaid = order.paymentMethod && order.paymentMethod !== 'counter' && order.paymentMethod !== 'cash';
        const now = new Date();
        const timeStr = now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
        const dateStr = now.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

        printer.align('ct');
        printer.style('b');
        printer.size(2, 2);
        printer.text(restaurantName || 'QRWaiter');
        printer.size(1, 1);
        printer.text('--------------------------------');

        printer.align('lt');
        printer.style('b');
        printer.size(2, 1);
        printer.text(`Order #${order.shortId}`);
        printer.size(1, 1);

        if (order.tableNumber) {
          printer.style('b');
          printer.size(2, 2);
          printer.text(`TABLE ${order.tableNumber}`);
          printer.size(1, 1);
        }

        printer.text(`${dateStr} ${timeStr}`);
        printer.text('--------------------------------');

        // Payment status banner
        printer.align('ct');
        printer.style('b');
        printer.size(2, 1);
        if (isPaid) {
          printer.text('*** PAID ***');
        } else {
          printer.text('** UNPAID - PAY AT COUNTER **');
        }
        printer.size(1, 1);
        printer.text('--------------------------------');

        // Items
        printer.align('lt');
        const items = order.cart?.items || [];
        for (const item of items) {
          printer.style('b');
          printer.text(`${item.qty}x ${item.name}`);
          printer.style('normal');
          printer.text(`   $${(item.price * item.qty).toFixed(2)}`);
        }

        printer.text('--------------------------------');

        // Total
        const total = items.reduce((sum, i) => sum + (i.price * i.qty), 0);
        printer.align('rt');
        printer.style('b');
        printer.size(1, 1);
        printer.text(`TOTAL: $${total.toFixed(2)}`);
        printer.align('lt');

        // Special instructions
        const instructions = order.cart?.specialInstructions || [];
        if (instructions.length > 0) {
          printer.text('');
          printer.text('================================');
          printer.style('b');
          printer.size(2, 1);
          printer.text('NOTES:');
          printer.size(1, 1);
          for (const note of instructions) {
            printer.text(`>> ${note}`);
          }
          printer.text('================================');
        }

        // Customer info
        if (order.customerName && order.customerName !== 'Guest') {
          printer.text('');
          printer.text(`Customer: ${order.customerName}`);
        }

        printer.text('');
        printer.text('');
        printer.cut();
        printer.close(() => {
          clearTimeout(timeout);
          resolve({ success: true });
        });
      } catch (e) {
        clearTimeout(timeout);
        try { device.close(); } catch (ex) {}
        resolve({ success: false, error: e.message });
      }
    });
  });
}

module.exports = { printOrderTicket };
