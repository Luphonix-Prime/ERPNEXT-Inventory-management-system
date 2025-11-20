import type { Express } from "express";
import { createServer, type Server } from "http";
import multer from "multer";
import { storage } from "./storage";
import { qrCodeService } from "./qr-service";
import {
  products,
  orders,
  orderItems,
  returns,
  returnItems,
  stockMovements,
  stockStats,
  discountCodes,
  accounts,
  insertProductSchema,
  insertOrderSchema,
  insertOrderItemSchema,
  insertReturnSchema,
  insertReturnItemSchema,
  insertStockMovementSchema,
  insertDiscountCodeSchema,
} from "@shared/schema";
import { z } from "zod";
import { fromZodError } from "zod-validation-error";
import { nanoid } from "nanoid";
import { log } from "./log";
import { db } from "./db";
import { emailService } from "./email-service";

// Configure multer for file uploads (in-memory storage)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024, // 5MB limit
  },
  fileFilter: (_req, file, cb) => {
    // Accept only image files
    if (file.mimetype.startsWith("image/")) {
      cb(null, true);
    } else {
      cb(new Error("Only image files are allowed"));
    }
  },
});

export async function registerRoutes(app: Express): Promise<Server> {
  // QR Code generation endpoint
  app.post("/api/qr-code/generate", async (req, res) => {
    try {
      const { data } = req.body;
      if (!data || typeof data !== "string") {
        return res.status(400).json({ error: "Data parameter is required" });
      }

      const qrCodeDataURL = await qrCodeService.generateQRCode(data);
      res.json({ qrCode: qrCodeDataURL });
    } catch (error) {
      res.status(500).json({ error: "Failed to generate QR code" });
    }
  });

  // Get QR code as image
  app.get("/api/qr-code/:data", async (req, res) => {
    try {
      const data = decodeURIComponent(req.params.data);
      const buffer = await qrCodeService.generateQRCodeBuffer(data);
      res.setHeader("Content-Type", "image/png");
      res.send(buffer);
    } catch (error) {
      res.status(500).json({ error: "Failed to generate QR code" });
    }
  });

  // Image upload endpoint
  app.post("/api/upload/image", upload.single("image"), async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ error: "No image file provided" });
      }

      // Convert buffer to base64 data URL
      const base64 = req.file.buffer.toString("base64");
      const dataURL = `data:${req.file.mimetype};base64,${base64}`;

      res.json({ url: dataURL });
    } catch (error) {
      res.status(500).json({ error: "Failed to upload image" });
    }
  });

  // Multiple image upload endpoint
  app.post("/api/upload/images", upload.array("images", 5), async (req, res) => {
    try {
      if (!req.files || !Array.isArray(req.files) || req.files.length === 0) {
        return res.status(400).json({ error: "No image files provided" });
      }

      const urls = req.files.map((file) => {
        const base64 = file.buffer.toString("base64");
        return `data:${file.mimetype};base64,${base64}`;
      });

      res.json({ urls });
    } catch (error) {
      res.status(500).json({ error: "Failed to upload images" });
    }
  });
  // Product routes
  app.get("/api/products", async (_req, res) => {
    try {
      const { frappeService } = await import('./frappe-service');
      
      // Check if ERPNext is enabled
      if (frappeService.isEnabled()) {
        // Fetch from ERPNext Stock Items
        const stockItems = await frappeService.getStockItems();
        
        // Transform ERPNext items to match our Product schema
        const products = stockItems.map((item: any) => ({
          id: item.name,
          productName: item.item_name || item.name,
          sku: item.item_code || item.name,
          category: item.item_group || 'Products',
          brand: item.brand || 'Unknown',
          description: item.description || '',
          color: 'N/A',
          size: 'N/A',
          fabric: null,
          pattern: null,
          gender: 'Unisex',
          price: item.standard_rate || '0.00',
          costPrice: item.valuation_rate || null,
          stockQuantity: Math.floor(item.stock_qty || 0),
          warehouse: item.warehouse || null,
          productImage: item.image || null,
          galleryImages: null,
          isFeatured: false,
          launchDate: null,
          rating: null,
          tags: null,
          createdAt: new Date(),
        }));
        
        res.json(products);
      } else {
        // Use local MySQL/SQLite database
        const products = await storage.getProducts();
        res.json(products);
      }
    } catch (error) {
      console.error("Error fetching products:", error);
      res.status(500).json({ error: "Failed to fetch products" });
    }
  });

  app.get("/api/products/:id", async (req, res) => {
    try {
      const product = await storage.getProduct(req.params.id);
      if (!product) {
        return res.status(404).json({ error: "Product not found" });
      }
      res.json(product);
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch product" });
    }
  });

  app.post("/api/products", async (req, res) => {
    try {
      const { frappeService } = await import('./frappe-service');

      // Helper to normalize numbers from UI (e.g. "$ 5,000" -> 5000)
      const toNumber = (v: any) =>
        v == null ? 0 : Number(String(v).replace(/[^\d.-]/g, '') || 0);

      const {
        productName,
        sku,
        description,
        category,
        brand,
        price,
        costPrice,
        stockQuantity,
        warehouse,
        color,
        size,
        fabric,
        pattern,
        gender
      } = req.body;

      // Check if SKU already exists
      const existing = await storage.getProductBySKU(sku);
      if (existing) {
        return res.status(400).json({ error: "Product with this SKU already exists" });
      }

      if (frappeService.isEnabled()) {
        // 1) Create Item in ERPNext
        const itemPayload = {
          item_code: sku,
          item_name: productName,
          description: description || '',
          stock_uom: 'Nos',
          item_group: category || 'Products',
          brand: brand || undefined,
          is_stock_item: 1,
          has_variants: 0,
          standard_rate: toNumber(costPrice) || undefined,
        };
        const item = await frappeService.createItem(itemPayload);

        // 2) Create Item Price (Standard Selling)
        await frappeService.createItemPrice({
          item_code: sku,
          price_list: 'Standard Selling',
          price_list_rate: toNumber(price),
        });

        // 3) Optional stock entry (Material Receipt) if qty > 0 and warehouse provided
        const qtyNum = toNumber(stockQuantity);
        if (qtyNum > 0 && warehouse) {
          try {
            const companyResp = await frappeService.client.get('/api/resource/Company', {
              params: { fields: JSON.stringify(['name']), limit_page_length: 1 },
            });
            const company = companyResp.data?.data?.[0]?.name;
            if (company) {
              await frappeService.createStockEntry({
                company,
                stock_entry_type: 'Material Receipt',
                posting_date: new Date().toISOString().slice(0, 10),
                items: [{
                  item_code: sku,
                  t_warehouse: warehouse,
                  qty: qtyNum,
                  basic_rate: toNumber(costPrice) || toNumber(price) || 0,
                }],
              });
            }
          } catch (seErr: any) {
            console.warn('Stock Entry creation failed:', seErr?.message);
          }
        }

        // 4) Create clothes variant record
        try {
          await frappeService.createClothes({
            item: item.name,
            color: color || 'N/A',
            size: size || 'N/A',
            fabric: fabric || null,
            pattern: pattern || null,
            gender: gender || 'Unisex',
          });
        } catch (clothesErr: any) {
          console.warn('Clothes record creation failed:', clothesErr?.message);
        }

        // Also save to local database
        const product = await storage.createProduct({
          productName,
          sku,
          description: description || '',
          category: category || 'Products',
          brand: brand || 'Unknown',
          color: color || 'N/A',
          size: size || 'N/A',
          fabric: fabric || null,
          pattern: pattern || null,
          gender: gender || 'Unisex',
          price: toNumber(price).toFixed(2),
          costPrice: toNumber(costPrice).toFixed(2),
          stockQuantity: qtyNum,
          warehouse: warehouse || null,
          productImage: item.image,
          galleryImages: null,
          isFeatured: false,
          launchDate: null,
          rating: null,
          tags: null,
        });

        console.log('Product created successfully in ERPNext and local DB:', product.sku);
        return res.status(201).json(product);
      }

      // ERPNext disabled → local DB only
      const product = await storage.createProduct({
        productName,
        sku,
        description: description || '',
        category: category || 'Products',
        brand: brand || 'Unknown',
        color: color || 'N/A',
        size: size || 'N/A',
        fabric: fabric || null,
        pattern: pattern || null,
        gender: gender || 'Unisex',
        price: toNumber(price).toFixed(2),
        costPrice: toNumber(costPrice).toFixed(2),
        stockQuantity: toNumber(stockQuantity),
        warehouse: warehouse || null,
        galleryImages: null,
        isFeatured: false,
        launchDate: null,
        rating: null,
        tags: null,
      });

      res.status(201).json(product);
    } catch (error: any) {
      console.error("Error creating product:", error);
      const errorMessage = error?.message || error?.toString() || "Failed to create product";
      res.status(500).json({ error: errorMessage });
    }
  });

  app.patch("/api/products/:id", async (req, res) => {
    try {
      const parsed = insertProductSchema.safeParse(req.body);
      if (!parsed.success) {
        const error = fromZodError(parsed.error);
        return res.status(400).json({ error: error.message });
      }

      // Check if SKU already exists for another product
      const existing = await storage.getProductBySKU(parsed.data.sku);
      if (existing && existing.id !== req.params.id) {
        return res.status(400).json({ error: "Product with this SKU already exists" });
      }

      const product = await storage.updateProduct(req.params.id, parsed.data);
      if (!product) {
        return res.status(404).json({ error: "Product not found" });
      }
      res.json(product);
    } catch (error) {
      res.status(500).json({ error: "Failed to update product" });
    }
  });

  app.delete("/api/products/:id", async (req, res) => {
    try {
      const success = await storage.deleteProduct(req.params.id);
      if (!success) {
        return res.status(404).json({ error: "Product not found" });
      }
      res.status(204).send();
    } catch (error: any) {
      console.error('Error deleting product:', error);
      const errorMessage = error.message || "Failed to delete product";
      res.status(500).json({ error: errorMessage });
    }
  });

  // Order routes
  app.get("/api/orders", async (_req, res) => {
    try {
      const { frappeService } = await import('./frappe-service');
      
      if (frappeService.isEnabled()) {
        // Fetch from ERPNext Sales Orders
        const salesOrders = await frappeService.getSalesOrders();
        
        // Transform ERPNext sales orders to match our Order schema
        const orders = await Promise.all(salesOrders.map(async (so: any) => {
          // Fetch order items
          const orderDetails = await frappeService.client.get(`/api/resource/Sales Order/${so.name}`);
          const items = orderDetails.data.data.items || [];
          
          return {
            id: so.name,
            orderNumber: so.name,
            customerName: so.customer,
            customerEmail: so.contact_email || '',
            customerPhone: so.contact_mobile || '',
            status: so.status.toLowerCase(),
            paymentMethod: 'cash',
            notes: '',
            totalAmount: so.grand_total || '0.00',
            createdAt: new Date(so.transaction_date),
            items: items.map((item: any) => ({
              id: item.name,
              orderId: so.name,
              productId: item.item_code,
              productName: item.item_name,
              sku: item.item_code,
              quantity: item.qty,
              unitPrice: item.rate,
              subtotal: item.amount,
            })),
          };
        }));
        
        res.json(orders);
      } else {
        // Use local database
        const orders = await storage.getOrders();
        res.json(orders);
      }
    } catch (error) {
      console.error("Error fetching orders:", error);
      res.status(500).json({ error: "Failed to fetch orders" });
    }
  });

  app.get("/api/orders/:id", async (req, res) => {
    try {
      const order = await storage.getOrder(req.params.id);
      if (!order) {
        return res.status(404).json({ error: "Order not found" });
      }
      res.json(order);
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch order" });
    }
  });

  app.get("/api/orders/customer/:email", async (req, res) => {
    try {
      const orders = await storage.getOrdersByCustomerEmail(req.params.email);
      res.json(orders);
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch orders" });
    }
  });

  app.post("/api/orders", async (req, res) => {
    try {
      const { items, ...orderData } = req.body;

      const parsedOrder = insertOrderSchema.safeParse(orderData);
      if (!parsedOrder.success) {
        const error = fromZodError(parsedOrder.error);
        return res.status(400).json({ error: error.message });
      }

      // Validate items
      if (!items || !Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: "Order must have at least one item" });
      }

      const orderItemsSchema = z.array(insertOrderItemSchema);
      const parsedItems = orderItemsSchema.safeParse(items);
      if (!parsedItems.success) {
        const error = fromZodError(parsedItems.error);
        return res.status(400).json({ error: error.message });
      }

      const order = await storage.createOrder(parsedOrder.data, parsedItems.data);
      res.status(201).json(order);
    } catch (error) {
      res.status(500).json({ error: "Failed to create order" });
    }
  });

  app.patch("/api/orders/:id", async (req, res) => {
    try {
      const parsed = insertOrderSchema.safeParse(req.body);
      if (!parsed.success) {
        const error = fromZodError(parsed.error);
        return res.status(400).json({ error: error.message });
      }

      const order = await storage.updateOrder(req.params.id, parsed.data);
      if (!order) {
        return res.status(404).json({ error: "Order not found" });
      }
      res.json(order);
    } catch (error) {
      res.status(500).json({ error: "Failed to update order" });
    }
  });

  app.delete("/api/orders/:id", async (req, res) => {
    try {
      const success = await storage.deleteOrder(req.params.id);
      if (!success) {
        return res.status(404).json({ error: "Order not found" });
      }
      res.status(204).send();
    } catch (error) {
      res.status(500).json({ error: "Failed to delete order" });
    }
  });

  // Stock Movement routes
  app.get("/api/stock-movements", async (req, res) => {
    try {
      const { frappeService } = await import('./frappe-service');
      
      if (frappeService.isEnabled()) {
        const itemCode = req.query.productId as string | undefined;
        const stockLedger = await frappeService.getStockLedger(itemCode);
        
        // Transform ERPNext stock ledger to match our StockMovement schema
        const movements = stockLedger.map((entry: any) => ({
          id: entry.name,
          productId: entry.item_code,
          productName: entry.item_code,
          sku: entry.item_code,
          type: entry.actual_qty > 0 ? 'in' : 'out',
          quantity: Math.abs(entry.actual_qty || 0),
          reason: entry.voucher_type || 'Stock Entry',
          notes: `${entry.voucher_type}: ${entry.voucher_no}`,
          createdAt: new Date(entry.posting_date),
        }));
        
        res.json(movements);
      } else {
        const productId = req.query.productId as string | undefined;
        const movements = await storage.getStockMovements(productId);
        res.json(movements);
      }
    } catch (error) {
      console.error("Error fetching stock movements:", error);
      res.status(500).json({ error: "Failed to fetch stock movements" });
    }
  });

  app.post("/api/stock-movements", async (req, res) => {
    try {
      const parsed = insertStockMovementSchema.safeParse(req.body);
      if (!parsed.success) {
        const error = fromZodError(parsed.error);
        return res.status(400).json({ error: error.message });
      }

      const movement = await storage.createStockMovement(parsed.data);
      res.status(201).json(movement);
    } catch (error) {
      res.status(500).json({ error: "Failed to create stock movement" });
    }
  });

  app.get("/api/stock-movements/low-stock", async (req, res) => {
    try {
      const threshold = req.query.threshold ? parseInt(req.query.threshold as string) : 10;
      const products = await storage.getLowStockProducts(threshold);
      res.json(products);
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch low stock products" });
    }
  });

  // Stock stats routes
  app.get("/api/stock-stats", async (_req, res) => {
    try {
      const stats = await storage.getStockStats();
      res.json(stats);
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch stock stats" });
    }
  });

  app.get("/api/stock-stats/:productId", async (req, res) => {
    try {
      const stats = await storage.getStockStatsByProduct(req.params.productId);
      if (!stats) {
        return res.status(404).json({ error: "Stock stats not found" });
      }
      res.json(stats);
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch stock stats" });
    }
  });

  // Return routes
  app.get("/api/returns", async (_req, res) => {
    try {
      const returns = await storage.getReturns();
      res.json(returns);
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch returns" });
    }
  });

  app.get("/api/returns/:id", async (req, res) => {
    try {
      const ret = await storage.getReturn(req.params.id);
      if (!ret) {
        return res.status(404).json({ error: "Return not found" });
      }
      res.json(ret);
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch return" });
    }
  });

  app.post("/api/returns", async (req, res) => {
    try {
      const { items, ...returnData } = req.body;

      console.log('Creating return with data:', {
        creditAmount: returnData.creditAmount,
        refundAmount: returnData.refundAmount,
        exchangeValue: returnData.exchangeValue,
        additionalPayment: returnData.additionalPayment,
        customerEmail: returnData.customerEmail,
        itemsCount: items?.length
      });

      const newReturn = await storage.createReturn(returnData, items);

      // Create discount code if there's a credit amount (return value > exchange value)
      // Parse credit amount - it can be null, undefined, or a string
      const creditAmount = returnData.creditAmount && returnData.creditAmount !== "0" && returnData.creditAmount !== "" 
        ? parseFloat(returnData.creditAmount) 
        : 0;
      
      console.log('Checking store credit creation:', {
        rawCreditAmount: returnData.creditAmount,
        parsedCreditAmount: creditAmount,
        hasEmail: !!returnData.customerEmail,
        shouldCreate: creditAmount > 0 && returnData.customerEmail
      });
      
      if (creditAmount > 0 && returnData.customerEmail) {
        const code = `CREDIT-${Date.now()}-${Math.random().toString(36).substr(2, 6).toUpperCase()}`;
        const expiresAt = new Date();
        expiresAt.setFullYear(expiresAt.getFullYear() + 1); // 1 year expiry

        console.log('Creating discount code for store credit:', {
          code,
          amount: creditAmount.toFixed(2),
          email: returnData.customerEmail
        });

        try {
          const discountCode = await storage.createDiscountCode({
            code,
            customerEmail: returnData.customerEmail,
            amount: creditAmount.toFixed(2),
            expiresAt,
          });

          console.log('Discount code created successfully:', {
            id: discountCode.id,
            code: discountCode.code,
            amount: discountCode.amount
          });

          // Send email notification
          try {
            await emailService.sendDiscountCode(
              returnData.customerEmail,
              code,
              creditAmount.toFixed(2),
              expiresAt
            );
            console.log('Email notification sent successfully');
          } catch (emailError) {
            console.error('Failed to send discount code email:', emailError);
          }
        } catch (discountError) {
          console.error('Failed to create discount code:', discountError);
          console.error('Discount code error details:', discountError);
        }
      } else {
        console.log('Skipping discount code creation:', {
          creditAmount,
          hasEmail: !!returnData.customerEmail,
          reason: creditAmount <= 0 ? 'No credit amount' : 'No customer email'
        });
      }

      // Log payable account if exchange value > return value
      if (returnData.additionalPayment && parseFloat(returnData.additionalPayment) > 0) {
        console.log('Payable account created:', {
          customerEmail: returnData.customerEmail,
          amount: returnData.additionalPayment,
          returnNumber: newReturn.returnNumber
        });
      }

      res.json(newReturn);
    } catch (error: any) {
      console.error('Error creating return:', error);
      res.status(500).json({ message: error.message });
    }
  });

  app.patch("/api/returns/:id", async (req, res) => {
    try {
      const parsed = insertReturnSchema.safeParse(req.body);
      if (!parsed.success) {
        const error = fromZodError(parsed.error);
        return res.status(400).json({ error: error.message });
      }

      const ret = await storage.updateReturn(req.params.id, parsed.data);
      if (!ret) {
        return res.status(404).json({ error: "Return not found" });
      }
      res.json(ret);
    } catch (error) {
      res.status(500).json({ error: "Failed to update return" });
    }
  });

  // Discount code routes
  app.get("/api/discount-codes", async (req, res) => {
    try {
      const customerEmail = req.query.customerEmail as string | undefined;
      const codes = await storage.getDiscountCodes(customerEmail);
      res.json(codes);
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch discount codes" });
    }
  });

  app.get("/api/discount-codes/:code", async (req, res) => {
    try {
      const code = await storage.getDiscountCode(req.params.code);
      if (!code) {
        return res.status(404).json({ error: "Discount code not found" });
      }
      res.json(code);
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch discount code" });
    }
  });

  app.post("/api/discount-codes/:code/use", async (req, res) => {
    try {
      const schema = z.object({
        amountUsed: z.string().refine((val) => {
          const num = parseFloat(val);
          return !isNaN(num) && num > 0;
        }, { message: "Amount used must be a positive number" }),
      });

      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        const error = fromZodError(parsed.error);
        return res.status(400).json({ error: error.message });
      }

      const result = await storage.useDiscountCode(req.params.code, parsed.data.amountUsed);

      if (!result.wasFound) {
        return res.status(404).json({ error: "Discount code not found" });
      }

      if (result.error) {
        return res.status(400).json({ error: result.error });
      }

      res.json({
        success: true,
        remainingCredit: result.updated,
        fullyUsed: result.wasDeleted
      });
    } catch (error) {
      res.status(500).json({ error: "Failed to use discount code" });
    }
  });

  app.delete("/api/discount-codes/:id", async (req, res) => {
    try {
      const success = await storage.deleteDiscountCode(req.params.id);
      if (!success) {
        return res.status(404).json({ error: "Discount code not found" });
      }
      res.status(204).send();
    } catch (error) {
      res.status(500).json({ error: "Failed to delete discount code" });
    }
  });

  // Frappe sync routes
  app.get("/api/frappe/items", async (_req, res) => {
    try {
      const { frappeService } = await import('./frappe-service');
      const items = await frappeService.getItems();
      res.json(items);
    } catch (error: any) {
      res.status(500).json({ error: error.message || "Failed to fetch items from Frappe" });
    }
  });

  app.post("/api/frappe/sync-products", async (_req, res) => {
    try {
      const { frappeService } = await import('./frappe-service');
      const localProducts = await storage.getProducts();
      const syncedCount = 0;

      for (const product of localProducts) {
        try {
          await frappeService.createItem({
            item_code: product.sku,
            item_name: product.productName,
            description: product.description || '',
            standard_rate: parseFloat(product.price.toString()),
            stock_uom: 'Nos',
            item_group: product.category || 'Products',
          });
        } catch (error: any) {
          console.error(`Failed to sync product ${product.sku}:`, error.message);
        }
      }

      res.json({ message: `Synced ${syncedCount} products to Frappe`, count: syncedCount });
    } catch (error: any) {
      res.status(500).json({ error: error.message || "Failed to sync products" });
    }
  });

  app.post("/api/frappe/sync-order/:id", async (req, res) => {
    try {
      const { frappeService } = await import('./frappe-service');
      const order = await storage.getOrder(req.params.id);
      if (!order) {
        return res.status(404).json({ error: "Order not found" });
      }

      // Create or get customer
      let customerName = order.customerEmail;
      try {
        await frappeService.createCustomer({
          customer_name: order.customerName,
          email_id: order.customerEmail,
          mobile_no: order.customerPhone || '',
        });
      } catch (error) {
        // Customer might already exist
      }

      // Create sales order in Frappe
      const salesOrder = await frappeService.createSalesOrder({
        customer: customerName,
        transaction_date: new Date().toISOString().split('T')[0],
        delivery_date: new Date().toISOString().split('T')[0],
        items: order.items.map(item => ({
          item_code: item.sku,
          qty: item.quantity,
          rate: parseFloat(item.unitPrice.toString()),
        })),
      });

      res.json({ message: "Order synced to Frappe", salesOrder });
    } catch (error: any) {
      res.status(500).json({ error: error.message || "Failed to sync order" });
    }
  });

  app.get("/api/frappe/stock-ledger", async (req, res) => {
    try {
      const { frappeService } = await import('./frappe-service');
      const itemCode = req.query.itemCode as string | undefined;
      const stockLedger = await frappeService.getStockLedger(itemCode);
      res.json(stockLedger);
    } catch (error: any) {
      res.status(500).json({ error: error.message || "Failed to fetch stock ledger" });
    }
  });

  // Accounts routes
  app.get("/api/accounts", async (_req, res) => {
    try {
      const accountsData = await db.select().from(accounts);
      res.json(accountsData);
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch accounts" });
    }
  });

  // Invoice generation
  app.get("/api/orders/:id/invoice", async (req, res) => {
    try {
      const order = await storage.getOrder(req.params.id);
      if (!order) {
        return res.status(404).json({ error: "Order not found" });
      }

      const {pdfService } = await import('./pdf-service');
      const pdfBuffer = await pdfService.generateInvoice(order);

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="invoice-${order.orderNumber}.pdf"`);
      res.send(pdfBuffer);
    } catch (error) {
      console.error('Invoice generation error:', error);
      res.status(500).json({ error: "Failed to generate invoice" });
    }
  });

  // Return invoice generation
  app.get("/api/returns/:id/invoice", async (req, res) => {
    try {
      const returnData = await storage.getReturn(req.params.id);
      if (!returnData) {
        return res.status(404).json({ error: "Return not found" });
      }

      const order = await storage.getOrder(returnData.orderId);
      if (!order) {
        return res.status(404).json({ error: "Original order not found" });
      }

      const {pdfService } = await import('./pdf-service');
      const pdfBuffer = await pdfService.generateReturnInvoice(returnData, order);

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="return-invoice-${returnData.returnNumber}.pdf"`);
      res.send(pdfBuffer);
    } catch (error) {
      console.error('Return invoice generation error:', error);
      res.status(500).json({ error: "Failed to generate return invoice" });
    }
  });

  const httpServer = createServer(app);

  return httpServer;
}