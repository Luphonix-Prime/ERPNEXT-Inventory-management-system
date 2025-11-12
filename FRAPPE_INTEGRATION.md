
# Frappe/ERPNext Integration Guide

## Setup

1. **Generate API Keys in Frappe/ERPNext:**
   - Log in to your ERPNext instance
   - Go to: User Menu → My Settings → API Access
   - Click "Generate Keys"
   - Copy the API Key and API Secret

2. **Configure Environment Variables:**
   Add these to your `.env` file:
   ```
   ERPNEXT_ENABLED=true
   FRAPPE_URL=http://127.0.0.1:8000
   FRAPPE_API_KEY=your_api_key_here
   FRAPPE_API_SECRET=your_api_secret_here
   ```

## Database Mode

The application supports two database modes:

- **ERPNEXT_ENABLED=false**: Uses your MySQL database (DATABASE_URL) for all operations
- **ERPNEXT_ENABLED=true**: Uses SQLite for local data and ERPNext as the backend for products, orders, and inventory

When ERPNext is enabled, the application will:
- Store local preferences and temporary data in SQLite
- Sync products, orders, and stock with ERPNext
- Use ERPNext's Item, Sales Order, and Stock Ledger features

## Available Endpoints

### Sync Products to Frappe
- **GET** `/api/frappe/items` - Fetch all items from Frappe
- **POST** `/api/frappe/sync-products` - Sync all local products to Frappe

### Sync Orders to Frappe
- **POST** `/api/frappe/sync-order/:id` - Sync a specific order to Frappe as Sales Order

### Stock Information
- **GET** `/api/frappe/stock-ledger?itemCode=ITEM-001` - Get stock ledger from Frappe

## Data Mapping

### Products → Items
- `sku` → `item_code`
- `productName` → `item_name`
- `description` → `description`
- `price` → `standard_rate`
- `category` → `item_group`

### Orders → Sales Orders
- `customerName` → `customer_name`
- `customerEmail` → `email_id`
- Order items are mapped to Sales Order items

## Usage Example

```javascript
// Fetch items from Frappe
const response = await fetch('/api/frappe/items');
const items = await response.json();

// Sync all products to Frappe
const syncResponse = await fetch('/api/frappe/sync-products', {
  method: 'POST'
});

// Sync specific order
const orderSync = await fetch('/api/frappe/sync-order/order-123', {
  method: 'POST'
});
```

## Notes

- Make sure your Frappe instance is running and accessible
- API keys must have sufficient permissions for creating/reading Items, Sales Orders, Customers, etc.
- The integration uses Frappe's REST API v2
