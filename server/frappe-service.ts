
import axios, { AxiosInstance } from 'axios';

class FrappeService {
  public client: AxiosInstance;
  private baseUrl: string;
  private apiKey: string;
  private apiSecret: string;
  private enabled: boolean;

  constructor() {
    this.enabled = process.env.ERPNEXT_ENABLED === 'true';
    this.baseUrl = process.env.FRAPPE_URL || 'http://127.0.0.1:8000';
    this.apiKey = process.env.FRAPPE_API_KEY || '';
    this.apiSecret = process.env.FRAPPE_API_SECRET || '';

    this.client = axios.create({
      baseURL: this.baseUrl,
      headers: {
        'Authorization': `token ${this.apiKey}:${this.apiSecret}`,
        'Content-Type': 'application/json',
      },
    });
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  private checkEnabled(): void {
    if (!this.enabled) {
      throw new Error('ERPNext integration is disabled. Set ERPNEXT_ENABLED=true in .env to enable it.');
    }
  }

  // Item/Product operations
  async getItems() {
    this.checkEnabled();
    try {
      const response = await this.client.get('/api/resource/Item', {
        params: {
          fields: JSON.stringify(['name', 'item_code', 'item_name', 'description', 'standard_rate', 'stock_uom', 'image', 'item_group', 'brand']),
          limit_page_length: 999,
        },
      });
      
      const items = response.data.data;
      
      // Fetch prices from Item Price doctype for each item
      for (const item of items) {
        try {
          const priceResponse = await this.client.get('/api/resource/Item Price', {
            params: {
              fields: JSON.stringify(['price_list_rate', 'price_list']),
              filters: JSON.stringify([['item_code', '=', item.item_code]]),
              limit_page_length: 1,
            },
          });
          
          if (priceResponse.data.data && priceResponse.data.data.length > 0) {
            // Use the price from Item Price doctype
            item.standard_rate = priceResponse.data.data[0].price_list_rate;
          }
        } catch (error) {
          console.error(`Failed to fetch price for item ${item.item_code}:`, error);
          // Keep the standard_rate from Item if Item Price fetch fails
        }
      }
      
      return items;
    } catch (error: any) {
      console.error('Frappe API error:', error.message);
      throw error;
    }
  }

  // Stock Item operations - for inventory display
  async getStockItems() {
    this.checkEnabled();
    try {
      // First, get all items with their details
      const itemsResponse = await this.client.get('/api/resource/Item', {
        params: {
          fields: JSON.stringify(['name', 'item_code', 'item_name', 'description', 'standard_rate', 'stock_uom', 'image', 'item_group', 'brand']),
          limit_page_length: 999,
        },
      });

      const allItems = itemsResponse.data.data;
      
      // Fetch prices from Item Price doctype for each item
      for (const item of allItems) {
        try {
          const priceResponse = await this.client.get('/api/resource/Item Price', {
            params: {
              fields: JSON.stringify(['price_list_rate', 'price_list']),
              filters: JSON.stringify([['item_code', '=', item.item_code]]),
              limit_page_length: 1,
            },
          });
          
          if (priceResponse.data.data && priceResponse.data.data.length > 0) {
            // Use the price from Item Price doctype
            item.standard_rate = priceResponse.data.data[0].price_list_rate;
          }
        } catch (error) {
          console.error(`Failed to fetch price for item ${item.item_code}:`, error);
          // Keep the standard_rate from Item if Item Price fetch fails
        }
      }
      
      // Then get stock balances using Stock Balance report or Bin doctype
      const items = [];
      
      for (const item of allItems) {
        try {
          // Get current stock from Bin doctype (stores actual warehouse quantities)
          const binResponse = await this.client.get('/api/resource/Bin', {
            params: {
              fields: JSON.stringify(['item_code', 'warehouse', 'actual_qty', 'valuation_rate']),
              filters: JSON.stringify([['item_code', '=', item.item_code], ['actual_qty', '>', 0]]),
              limit_page_length: 999,
            },
          });

          if (binResponse.data.data && binResponse.data.data.length > 0) {
            // Sum up quantities across all warehouses
            let totalQty = 0;
            let warehouse = binResponse.data.data[0].warehouse;
            let valuationRate = binResponse.data.data[0].valuation_rate || item.standard_rate || 0;

            binResponse.data.data.forEach((bin: any) => {
              totalQty += bin.actual_qty || 0;
            });

            items.push({
              ...item,
              stock_qty: totalQty,
              warehouse: warehouse,
              valuation_rate: valuationRate,
            });
          }
        } catch (error) {
          console.error(`Failed to fetch stock for item ${item.item_code}:`, error);
          // Include item with zero stock
          items.push({
            ...item,
            stock_qty: 0,
            warehouse: null,
            valuation_rate: item.standard_rate || 0,
          });
        }
      }

      return items;
    } catch (error: any) {
      console.error('Frappe API error:', error.message);
      throw error;
    }
  }

  async getItem(itemCode: string) {
    this.checkEnabled();
    try {
      const response = await this.client.get(`/api/resource/Item/${itemCode}`);
      return response.data.data;
    } catch (error: any) {
      console.error('Frappe API error:', error.message);
      throw error;
    }
  }

  async createItem(itemData: any) {
    this.checkEnabled();
    try {
      const response = await this.client.post('/api/resource/Item', itemData);
      return response.data.data;
    } catch (error: any) {
      console.error('Frappe API error:', error.message);
      throw error;
    }
  }

  async updateItem(itemCode: string, itemData: any) {
    this.checkEnabled();
    try {
      const response = await this.client.put(`/api/resource/Item/${itemCode}`, itemData);
      return response.data.data;
    } catch (error: any) {
      console.error('Frappe API error:', error.message);
      throw error;
    }
  }

  // Sales Order operations
  async getSalesOrders() {
    this.checkEnabled();
    try {
      const response = await this.client.get('/api/resource/Sales Order', {
        params: {
          fields: JSON.stringify(['name', 'customer', 'transaction_date', 'grand_total', 'status']),
          limit_page_length: 999,
        },
      });
      return response.data.data;
    } catch (error: any) {
      console.error('Frappe API error:', error.message);
      throw error;
    }
  }

  async createSalesOrder(orderData: any) {
    this.checkEnabled();
    try {
      const response = await this.client.post('/api/resource/Sales Order', orderData);
      return response.data.data;
    } catch (error: any) {
      console.error('Frappe API error:', error.message);
      throw error;
    }
  }

  // Stock Entry operations
  async createStockEntry(stockData: any) {
    this.checkEnabled();
    try {
      const response = await this.client.post('/api/resource/Stock Entry', stockData);
      return response.data.data;
    } catch (error: any) {
      console.error('Frappe API error:', error.message);
      throw error;
    }
  }

  // Stock Ledger operations
  async getStockLedger(itemCode?: string) {
    this.checkEnabled();
    try {
      const filters: any = {};
      if (itemCode) {
        filters.item_code = itemCode;
      }
      const response = await this.client.get('/api/resource/Stock Ledger Entry', {
        params: {
          fields: JSON.stringify(['item_code', 'qty_after_transaction', 'posting_date', 'voucher_type', 'voucher_no']),
          filters: JSON.stringify(filters),
          limit_page_length: 999,
        },
      });
      return response.data.data;
    } catch (error: any) {
      console.error('Frappe API error:', error.message);
      throw error;
    }
  }

  // Customer operations
  async getCustomers() {
    this.checkEnabled();
    try {
      const response = await this.client.get('/api/resource/Customer', {
        params: {
          fields: JSON.stringify(['name', 'customer_name', 'email_id', 'mobile_no']),
          limit_page_length: 999,
        },
      });
      return response.data.data;
    } catch (error: any) {
      console.error('Frappe API error:', error.message);
      throw error;
    }
  }

  async createCustomer(customerData: any) {
    this.checkEnabled();
    try {
      const response = await this.client.post('/api/resource/Customer', customerData);
      return response.data.data;
    } catch (error: any) {
      console.error('Frappe API error:', error.message);
      throw error;
    }
  }

  // Sales Invoice operations
  async createSalesInvoice(invoiceData: any) {
    this.checkEnabled();
    try {
      const response = await this.client.post('/api/resource/Sales Invoice', invoiceData);
      return response.data.data;
    } catch (error: any) {
      console.error('Frappe API error:', error.message);
      throw error;
    }
  }

  // Payment Entry operations
  async createPaymentEntry(paymentData: any) {
    this.checkEnabled();
    try {
      const response = await this.client.post('/api/resource/Payment Entry', paymentData);
      return response.data.data;
    } catch (error: any) {
      console.error('Frappe API error:', error.message);
      throw error;
    }
  }
}

export const frappeService = new FrappeService();
