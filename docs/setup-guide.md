# Restaurant Setup Guide

How to onboard a new restaurant onto OrderBot.

## Prerequisites

- OrderBot server running (locally or on your VPS)
- Admin password

## Step 1: Create the Restaurant

1. Go to `https://qrwaiter.app/admin`
2. Log in with the admin password
3. Click **Add Restaurant**
4. Fill in:
   - **Name**: Restaurant's display name (e.g. "Haifa Coffee & Books")
   - **Slug**: URL-friendly identifier, lowercase, no spaces (e.g. `haifa`)
   - **Owner Password**: The restaurant owner will use this to log into their dashboard
   - **Kitchen PIN**: 4-digit PIN for kitchen staff (e.g. `1234`)
   - **Number of Tables**: How many QR codes to generate
   - **Google Review URL** (optional): Their Google Business review link

## Step 2: Add the Menu

1. Go to `https://qrwaiter.app/owner/{slug}` (e.g. `/owner/haifa`)
2. Log in with the owner password you set
3. In the **Menu** tab:
   - Add categories (e.g. "Hot Drinks", "Burgers", "Sides")
   - Add items to each category with name, price, and description
   - Upload photos for each item (JPG/PNG, auto-resized to 600x400)
   - Add size options (e.g. Regular $4.99, Large $6.99)
   - Add flavor/variety options (e.g. Vanilla, Caramel, Hazelnut)

## Step 3: Print QR Codes

1. In the owner dashboard, go to the **QR Codes** tab
2. Each table has its own QR code that links to `https://qrwaiter.app/menu/{slug}?table={number}`
3. Click **Print** to get printer-friendly QR code stickers
4. Place one QR code on each table

## Step 4: Set Up the Kitchen Display

1. Open `https://qrwaiter.app/kitchen/{slug}` on a tablet or screen in the kitchen
2. Enter the kitchen PIN
3. Keep this page open — it receives real-time order alerts via WebSocket
4. Orders show with:
   - Table number
   - Items ordered with sizes and flavors
   - Special instructions (highlighted)
   - Timer showing how long since the order came in

## Step 5: Test the Flow

1. Scan one of the QR codes with your phone
2. Add items to cart
3. Place an order
4. Verify it appears on the kitchen display
5. Mark it as "Preparing" then "Ready" on the kitchen display
6. Verify the customer's tracking page updates

## Restaurant Owner Access

The restaurant owner can manage everything at `https://qrwaiter.app/owner/{slug}`:

- **Menu**: Add/edit/remove items, upload photos, manage categories
- **Orders**: View all orders, filter by status
- **Reviews**: Read customer reviews and ratings
- **Settings**: Update restaurant name, Google Review URL, kitchen PIN
- **QR Codes**: Generate and print table QR stickers

## URLs for the Restaurant

| Page | URL | Who uses it |
|------|-----|-------------|
| Customer menu | `/menu/{slug}?table={n}` | Customers (via QR code) |
| Owner dashboard | `/owner/{slug}` | Restaurant owner |
| Kitchen display | `/kitchen/{slug}` | Kitchen staff |
| Reviews | `/review/{slug}` | Customers (after order) |
