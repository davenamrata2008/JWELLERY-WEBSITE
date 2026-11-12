const express = require("express");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const COOKIE_NAME = "lj_admin_session";
const ORDER_STATUSES = ["Pending", "Placed", "Processing", "Shipped", "Delivered", "Cancelled"];
const ADMIN_UPDATABLE_ORDER_STATUSES = ["Pending", "Processing", "Shipped", "Delivered", "Cancelled"];
const MESSAGE_STATUSES = ["Unread", "Read", "Replied"];
const FRONTEND_IMG_DIR = path.join(__dirname, "../frontend/img");
const UPLOAD_IMG_DIR = path.join(FRONTEND_IMG_DIR, "uploads");

let runtimeFallbackSecret = null;

function getSessionSecret() {
  if (process.env.ADMIN_SESSION_SECRET && process.env.ADMIN_SESSION_SECRET.length >= 32) {
    return process.env.ADMIN_SESSION_SECRET;
  }
  if (!runtimeFallbackSecret) {
    runtimeFallbackSecret = crypto.randomBytes(32).toString("hex");
    console.warn("ADMIN_SESSION_SECRET not set in backend/.env; using an ephemeral session secret for this run.");
  }
  return runtimeFallbackSecret;
}

function parseCookies(cookieHeader = "") {
  const cookies = {};
  for (const part of String(cookieHeader).split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) cookies[key] = decodeURIComponent(val);
  }
  return cookies;
}

function signToken(rawToken) {
  const sig = crypto.createHmac("sha256", getSessionSecret()).update(rawToken).digest("hex");
  return `${rawToken}.${sig}`;
}

function verifySignedToken(cookieValue) {
  if (!cookieValue || typeof cookieValue !== "string") return null;
  const parts = cookieValue.split(".");
  if (parts.length !== 2) return null;
  const [rawToken, providedSig] = parts;
  if (!/^[a-f0-9]{64}$/i.test(rawToken) || !/^[a-f0-9]{64}$/i.test(providedSig)) return null;
  const expectedSig = crypto.createHmac("sha256", getSessionSecret()).update(rawToken).digest("hex");
  const a = Buffer.from(providedSig, "hex");
  const b = Buffer.from(expectedSig, "hex");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return rawToken;
}

function hashToken(rawToken) {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

function setSessionCookie(res, signedValue, maxAgeSec = 86400) {
  res.setHeader(
    "Set-Cookie",
    `${COOKIE_NAME}=${encodeURIComponent(signedValue)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}`
  );
}

function clearSessionCookie(res) {
  res.setHeader(
    "Set-Cookie",
    `${COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`
  );
}

function createAdminModule({ db, query, validId, fail, ensureColumn, hashPassword, passwordMatches }) {
  const router = express.Router();
  const loginAttempts = new Map(); // ip -> { count, lockedUntil }

  async function ensureAdminSchema() {
    await ensureColumn("products", "is_active", "TINYINT(1) NOT NULL DEFAULT 1");
    await ensureColumn("users", "account_status", "VARCHAR(20) NOT NULL DEFAULT 'Active'");

    await query(`
      CREATE TABLE IF NOT EXISTS categories (
        id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(50) NOT NULL UNIQUE,
        description VARCHAR(255) NULL,
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
    `);

    await query(`
      INSERT IGNORE INTO categories (name)
      SELECT DISTINCT category FROM products
      WHERE category IS NOT NULL AND TRIM(category) <> ''
      ORDER BY category
    `);

    await query(`
      CREATE TABLE IF NOT EXISTS contact_messages (
        id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(120) NOT NULL,
        email VARCHAR(150) NOT NULL,
        phone VARCHAR(30) NULL,
        subject VARCHAR(180) NOT NULL,
        message TEXT NOT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'Unread',
        admin_notes TEXT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
    `);

    await query(`
      CREATE TABLE IF NOT EXISTS admins (
        id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        full_name VARCHAR(100) NOT NULL,
        email VARCHAR(150) NOT NULL UNIQUE,
        role VARCHAR(50) NOT NULL DEFAULT 'Store Administrator',
        password_hash VARCHAR(255) NOT NULL,
        last_login_at TIMESTAMP NULL DEFAULT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
    `);

    await query(`
      CREATE TABLE IF NOT EXISTS admin_sessions (
        id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        admin_id INT NOT NULL,
        token_hash CHAR(64) NOT NULL UNIQUE,
        expires_at DATETIME NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT fk_admin_session_admin FOREIGN KEY (admin_id) REFERENCES admins(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
    `);

    await query("DELETE FROM admin_sessions WHERE expires_at <= NOW()");

    const [{ cnt }] = await query("SELECT COUNT(*) AS cnt FROM admins");
    if (Number(cnt) === 0) {
      const email = (process.env.ADMIN_BOOTSTRAP_EMAIL || "").trim().toLowerCase();
      const fullName = (process.env.ADMIN_BOOTSTRAP_NAME || "Store Administrator").trim();
      const initialPassword = process.env.ADMIN_BOOTSTRAP_PASSWORD || "";
      if (email && /^\S+@\S+\.\S+$/.test(email) && initialPassword.length >= 8) {
        const passwordHash = await hashPassword(initialPassword);
        await query(
          "INSERT INTO admins (full_name, email, role, password_hash) VALUES (?, ?, ?, ?)",
          [fullName, email, "Store Administrator", passwordHash]
        );
        console.log(`Initial admin account provisioned: ${email}`);
      } else {
        console.warn("No admin user configured. Set ADMIN_BOOTSTRAP_EMAIL and ADMIN_BOOTSTRAP_PASSWORD (8+ chars) in backend/.env and restart.");
      }
    }
  }

  async function resolveAuthenticatedAdmin(req) {
    const cookies = parseCookies(req.headers.cookie || "");
    const rawToken = verifySignedToken(cookies[COOKIE_NAME]);
    if (!rawToken) return null;
    const tokenHash = hashToken(rawToken);
    const rows = await query(
      `SELECT a.id, a.full_name AS fullName, a.email, a.role, a.last_login_at AS lastLoginAt, a.created_at AS createdAt, s.token_hash AS tokenHash
       FROM admin_sessions s
       JOIN admins a ON a.id = s.admin_id
       WHERE s.token_hash = ? AND s.expires_at > NOW()
       LIMIT 1`,
      [tokenHash]
    );
    return rows.length ? rows[0] : null;
  }

  async function requireAdmin(req, res, next) {
    try {
      const admin = await resolveAuthenticatedAdmin(req);
      if (!admin) {
        return res.status(401).json({ success: false, message: "Admin authentication required" });
      }
      req.admin = admin;
      next();
    } catch (error) {
      fail(res, error, "Authentication check failed");
    }
  }

  // ===== Admin Auth Routes =====
  router.post("/auth/login", async (req, res) => {
    const ip = req.ip || "local";
    const tracker = loginAttempts.get(ip);
    if (tracker && tracker.lockedUntil && tracker.lockedUntil > Date.now()) {
      return res.status(429).json({ success: false, message: "Too many login attempts. Please wait a few minutes and try again." });
    }

    const email = String(req.body.email || "").trim().toLowerCase();
    const password = String(req.body.password || "");
    if (!email || !password) {
      return res.status(400).json({ success: false, message: "Email and password are required" });
    }

    try {
      const rows = await query(
        "SELECT id, full_name, email, role, password_hash, last_login_at, created_at FROM admins WHERE email = ? LIMIT 1",
        [email]
      );
      const valid = rows.length > 0 && (await passwordMatches(password, rows[0].password_hash));
      if (!valid) {
        const nextCount = (tracker?.count || 0) + 1;
        loginAttempts.set(ip, {
          count: nextCount,
          lockedUntil: nextCount >= 10 ? Date.now() + 5 * 60 * 1000 : 0
        });
        return res.status(401).json({ success: false, message: "Invalid administrator email or password" });
      }

      loginAttempts.delete(ip);
      const admin = rows[0];
      const rawToken = crypto.randomBytes(32).toString("hex");
      const tokenHash = hashToken(rawToken);
      await query("DELETE FROM admin_sessions WHERE expires_at <= NOW()");
      await query(
        "INSERT INTO admin_sessions (admin_id, token_hash, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL 24 HOUR))",
        [admin.id, tokenHash]
      );
      await query("UPDATE admins SET last_login_at = NOW() WHERE id = ?", [admin.id]);

      setSessionCookie(res, signToken(rawToken), 86400);
      res.json({
        success: true,
        message: "Welcome back to the LuxuryJewels Admin Studio",
        admin: {
          id: admin.id,
          fullName: admin.full_name,
          email: admin.email,
          role: admin.role,
          lastLoginAt: new Date().toISOString(),
          createdAt: admin.created_at
        }
      });
    } catch (error) {
      fail(res, error, "Could not authenticate administrator");
    }
  });

  router.post("/auth/logout", async (req, res) => {
    try {
      const cookies = parseCookies(req.headers.cookie || "");
      const rawToken = verifySignedToken(cookies[COOKIE_NAME]);
      if (rawToken) {
        await query("DELETE FROM admin_sessions WHERE token_hash = ?", [hashToken(rawToken)]);
      }
      clearSessionCookie(res);
      res.json({ success: true, message: "Signed out safely" });
    } catch (error) {
      clearSessionCookie(res);
      res.json({ success: true, message: "Signed out" });
    }
  });

  router.get("/auth/me", async (req, res) => {
    try {
      const admin = await resolveAuthenticatedAdmin(req);
      if (!admin) {
        return res.status(401).json({ success: false, message: "Not authenticated" });
      }
      res.json({
        success: true,
        admin: {
          id: admin.id,
          fullName: admin.fullName,
          email: admin.email,
          role: admin.role,
          lastLoginAt: admin.lastLoginAt,
          createdAt: admin.createdAt
        }
      });
    } catch (error) {
      fail(res, error, "Could not verify admin session");
    }
  });

  // Protect all routes below this line
  router.use(requireAdmin);

  // ===== Dashboard Analytics =====
  router.get("/dashboard", async (req, res) => {
    try {
      const [metrics] = await query(`
        SELECT
          (SELECT COALESCE(SUM(CASE WHEN STATUS <> 'Cancelled' THEN total_amount ELSE 0 END), 0) FROM orders) AS totalRevenue,
          (SELECT COUNT(*) FROM orders) AS totalOrders,
          (SELECT COUNT(*) FROM products) AS totalProducts,
          (SELECT COUNT(*) FROM users) AS totalCustomers,
          (SELECT COUNT(*) FROM orders WHERE STATUS IN ('Pending', 'Placed', 'Processing', 'Shipped')) AS pendingOrders,
          (SELECT COUNT(*) FROM orders WHERE STATUS = 'Delivered') AS completedOrders,
          (SELECT COUNT(*) FROM orders WHERE STATUS = 'Cancelled') AS cancelledOrders,
          (SELECT COUNT(*) FROM products WHERE stock <= 5) AS lowStockCount,
          (SELECT COUNT(*) FROM products WHERE stock = 0) AS outOfStockCount,
          (SELECT COUNT(*) FROM newsletter_subscribers) AS subscriberCount,
          (SELECT COUNT(*) FROM contact_messages WHERE status = 'Unread') AS unreadMessagesCount
      `);

      const recentOrders = await query(`
        SELECT
          o.id,
          o.user_id AS userId,
          u.full_name AS customerName,
          u.email AS customerEmail,
          o.total_amount AS totalAmount,
          o.STATUS AS status,
          o.payment_method AS paymentMethod,
          o.created_at AS createdAt,
          COALESCE(SUM(oi.quantity), 0) AS itemCount
        FROM orders o
        JOIN users u ON u.id = o.user_id
        LEFT JOIN order_items oi ON oi.order_id = o.id
        GROUP BY o.id, o.user_id, u.full_name, u.email, o.total_amount, o.STATUS, o.payment_method, o.created_at
        ORDER BY o.created_at DESC, o.id DESC
        LIMIT 8
      `);

      const monthlySales = await query(`
        SELECT
          DATE_FORMAT(created_at, '%Y-%m') AS monthKey,
          DATE_FORMAT(created_at, '%b %Y') AS monthLabel,
          COALESCE(SUM(CASE WHEN STATUS <> 'Cancelled' THEN total_amount ELSE 0 END), 0) AS revenue,
          COUNT(*) AS orderCount
        FROM orders
        GROUP BY DATE_FORMAT(created_at, '%Y-%m'), DATE_FORMAT(created_at, '%b %Y')
        ORDER BY monthKey ASC
      `);

      const bestSellingProducts = await query(`
        SELECT
          p.id,
          p.NAME AS name,
          p.category,
          p.price,
          p.image,
          p.stock,
          COALESCE(SUM(oi.quantity), 0) AS unitsSold,
          COALESCE(SUM(oi.quantity * oi.price), 0) AS revenue
        FROM order_items oi
        JOIN orders o ON o.id = oi.order_id AND o.STATUS <> 'Cancelled'
        JOIN products p ON p.id = oi.product_id
        GROUP BY p.id, p.NAME, p.category, p.price, p.image, p.stock
        ORDER BY unitsSold DESC, revenue DESC
        LIMIT 6
      `);

      const statusDistribution = await query(`
        SELECT COALESCE(STATUS, 'Pending') AS status, COUNT(*) AS count, COALESCE(SUM(total_amount), 0) AS amount
        FROM orders
        GROUP BY COALESCE(STATUS, 'Pending')
        ORDER BY count DESC
      `);

      const categoryBreakdown = await query(`
        SELECT
          p.category,
          COUNT(DISTINCT p.id) AS productCount,
          COALESCE(SUM(CASE WHEN o.id IS NOT NULL THEN oi.quantity * oi.price ELSE 0 END), 0) AS salesRevenue,
          COALESCE(SUM(CASE WHEN o.id IS NOT NULL THEN oi.quantity ELSE 0 END), 0) AS unitsSold
        FROM products p
        LEFT JOIN order_items oi ON oi.product_id = p.id
        LEFT JOIN orders o ON o.id = oi.order_id AND o.STATUS <> 'Cancelled'
        GROUP BY p.category
        ORDER BY salesRevenue DESC, productCount DESC
      `);

      const lowStockProducts = await query(`
        SELECT id, NAME AS name, category, stock
        FROM products
        WHERE stock <= 5
        ORDER BY stock ASC, id ASC
        LIMIT 6
      `);

      res.json({
        success: true,
        metrics: {
          totalRevenue: Number(metrics.totalRevenue || 0),
          totalOrders: Number(metrics.totalOrders || 0),
          totalProducts: Number(metrics.totalProducts || 0),
          totalCustomers: Number(metrics.totalCustomers || 0),
          pendingOrders: Number(metrics.pendingOrders || 0),
          completedOrders: Number(metrics.completedOrders || 0),
          cancelledOrders: Number(metrics.cancelledOrders || 0),
          lowStockCount: Number(metrics.lowStockCount || 0),
          outOfStockCount: Number(metrics.outOfStockCount || 0),
          subscriberCount: Number(metrics.subscriberCount || 0),
          unreadMessagesCount: Number(metrics.unreadMessagesCount || 0)
        },
        recentOrders,
        monthlySales: monthlySales.map((row) => ({
          monthKey: row.monthKey,
          monthLabel: row.monthLabel,
          revenue: Number(row.revenue),
          orderCount: Number(row.orderCount)
        })),
        bestSellingProducts: bestSellingProducts.map((row) => ({
          ...row,
          price: Number(row.price),
          stock: Number(row.stock),
          unitsSold: Number(row.unitsSold),
          revenue: Number(row.revenue)
        })),
        statusDistribution: statusDistribution.map((row) => ({
          status: row.status,
          count: Number(row.count),
          amount: Number(row.amount)
        })),
        categoryBreakdown: categoryBreakdown.map((row) => ({
          category: row.category,
          productCount: Number(row.productCount),
          salesRevenue: Number(row.salesRevenue),
          unitsSold: Number(row.unitsSold)
        })),
        notifications: {
          lowStockProducts,
          pendingOrderCount: Number(metrics.pendingOrders || 0),
          unreadMessagesCount: Number(metrics.unreadMessagesCount || 0)
        }
      });
    } catch (error) {
      fail(res, error, "Could not load dashboard metrics");
    }
  });

  // ===== Product Images Gallery & Upload =====
  router.get("/images", (req, res) => {
    try {
      const files = [];
      const addFromDir = (dir, prefix) => {
        if (!fs.existsSync(dir)) return;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (entry.isFile() && /\.(avif|jpe?g|jfif|png|webp|gif)$/i.test(entry.name)) {
            files.push(`${prefix}${entry.name}`);
          }
        }
      };
      addFromDir(FRONTEND_IMG_DIR, "img/");
      addFromDir(UPLOAD_IMG_DIR, "img/uploads/");
      res.json({ success: true, images: files });
    } catch (error) {
      fail(res, error, "Could not list product images");
    }
  });

  router.post("/upload-image", (req, res) => {
    try {
      const { filename, dataUrl } = req.body;
      const match = String(dataUrl || "").match(/^data:image\/(png|jpeg|jpg|webp|avif|gif);base64,([A-Za-z0-9+/=]+)$/i);
      if (!match) {
        return res.status(400).json({ success: false, message: "Please select a valid PNG, JPG, WEBP, AVIF, or GIF image" });
      }
      const buffer = Buffer.from(match[2], "base64");
      if (buffer.length === 0 || buffer.length > 3 * 1024 * 1024) {
        return res.status(400).json({ success: false, message: "Image size must be under 3 MB" });
      }
      fs.mkdirSync(UPLOAD_IMG_DIR, { recursive: true });
      const rawExt = match[1].toLowerCase() === "jpeg" ? "jpg" : match[1].toLowerCase();
      const baseName = path
        .basename(String(filename || "product"), path.extname(String(filename || "")))
        .replace(/[^a-zA-Z0-9_-]/g, "-")
        .replace(/-+/g, "-")
        .slice(0, 40) || "product";
      const storedName = `${baseName}-${Date.now()}.${rawExt}`;
      fs.writeFileSync(path.join(UPLOAD_IMG_DIR, storedName), buffer);
      res.status(201).json({ success: true, imagePath: `img/uploads/${storedName}` });
    } catch (error) {
      fail(res, error, "Could not upload image");
    }
  });

  // ===== Product Management =====
  router.get("/products", async (req, res) => {
    try {
      const search = String(req.query.q || "").trim();
      const category = String(req.query.category || "").trim();
      const stockFilter = String(req.query.stockFilter || "").trim();
      const sort = String(req.query.sort || "id_asc").trim();

      const where = [];
      const params = [];

      if (search) {
        where.push("(p.NAME LIKE ? OR p.description LIKE ? OR p.category LIKE ? OR CAST(p.id AS CHAR) = ?)");
        const like = `%${search}%`;
        params.push(like, like, like, search);
      }
      if (category && category !== "all") {
        where.push("p.category = ?");
        params.push(category);
      }
      if (stockFilter === "in_stock") where.push("p.stock > 5 AND COALESCE(p.is_active, 1) = 1");
      else if (stockFilter === "low_stock") where.push("p.stock BETWEEN 1 AND 5");
      else if (stockFilter === "out_of_stock") where.push("p.stock <= 0");
      else if (stockFilter === "hidden") where.push("COALESCE(p.is_active, 1) = 0");
      else if (stockFilter === "active") where.push("COALESCE(p.is_active, 1) = 1");

      const sortMap = {
        id_asc: "p.id ASC",
        newest: "p.created_at DESC, p.id DESC",
        price_asc: "p.price ASC, p.id ASC",
        price_desc: "p.price DESC, p.id ASC",
        stock_asc: "p.stock ASC, p.id ASC",
        name_asc: "p.NAME ASC"
      };
      const orderBy = sortMap[sort] || sortMap.id_asc;
      const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

      const rows = await query(
        `SELECT
          p.id,
          p.NAME AS name,
          p.category,
          p.price,
          p.image,
          p.description,
          p.stock,
          COALESCE(p.is_active, 1) AS isActive,
          p.created_at AS createdAt,
          COALESCE(SUM(CASE WHEN o.id IS NOT NULL THEN oi.quantity ELSE 0 END), 0) AS unitsSold,
          COUNT(DISTINCT oi.order_id) AS orderCount
         FROM products p
         LEFT JOIN order_items oi ON oi.product_id = p.id
         LEFT JOIN orders o ON o.id = oi.order_id AND o.STATUS <> 'Cancelled'
         ${whereSql}
         GROUP BY p.id, p.NAME, p.category, p.price, p.image, p.description, p.stock, p.is_active, p.created_at
         ORDER BY ${orderBy}`,
        params
      );

      res.json({
        success: true,
        products: rows.map((row) => ({
          ...row,
          price: Number(row.price),
          stock: Number(row.stock),
          isActive: Number(row.isActive) === 1,
          unitsSold: Number(row.unitsSold),
          orderCount: Number(row.orderCount)
        }))
      });
    } catch (error) {
      fail(res, error, "Could not load products");
    }
  });

  router.post("/products", async (req, res) => {
    const name = String(req.body.name || "").trim();
    const category = String(req.body.category || "").trim();
    const price = Number(req.body.price);
    const stock = req.body.stock === undefined || req.body.stock === "" ? 0 : Number(req.body.stock);
    const image = String(req.body.image || "img/s1.avif").trim() || "img/s1.avif";
    const description = String(req.body.description || "").trim();
    const isActive = req.body.isActive === undefined ? 1 : req.body.isActive ? 1 : 0;

    if (!name || !category || !Number.isFinite(price) || price <= 0 || !Number.isInteger(stock) || stock < 0) {
      return res.status(400).json({
        success: false,
        message: "Valid product name, category, positive price, and non-negative integer stock are required"
      });
    }

    try {
      await query("INSERT IGNORE INTO categories (name) VALUES (?)", [category]);
      const result = await query(
        "INSERT INTO products (NAME, category, price, image, description, stock, is_active) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [name, category, price, image, description, stock, isActive]
      );
      const [created] = await query(
        "SELECT id, NAME AS name, category, price, image, description, stock, COALESCE(is_active, 1) AS isActive, created_at AS createdAt FROM products WHERE id = ?",
        [result.insertId]
      );
      res.status(201).json({
        success: true,
        message: "Product created successfully",
        product: { ...created, price: Number(created.price), stock: Number(created.stock), isActive: Number(created.isActive) === 1 }
      });
    } catch (error) {
      fail(res, error, "Could not create product");
    }
  });

  router.put("/products/:id", async (req, res) => {
    if (!validId(req.params.id)) return res.status(400).json({ success: false, message: "Invalid product ID" });
    const name = String(req.body.name || "").trim();
    const category = String(req.body.category || "").trim();
    const price = Number(req.body.price);
    const stock = Number(req.body.stock);
    const image = String(req.body.image || "img/s1.avif").trim() || "img/s1.avif";
    const description = String(req.body.description || "").trim();
    const isActive = req.body.isActive === undefined ? 1 : req.body.isActive ? 1 : 0;

    if (!name || !category || !Number.isFinite(price) || price <= 0 || !Number.isInteger(stock) || stock < 0) {
      return res.status(400).json({
        success: false,
        message: "Valid product name, category, positive price, and non-negative integer stock are required"
      });
    }

    try {
      const existing = await query("SELECT id FROM products WHERE id = ?", [req.params.id]);
      if (!existing.length) return res.status(404).json({ success: false, message: "Product not found" });

      await query("INSERT IGNORE INTO categories (name) VALUES (?)", [category]);
      await query(
        "UPDATE products SET NAME = ?, category = ?, price = ?, image = ?, description = ?, stock = ?, is_active = ? WHERE id = ?",
        [name, category, price, image, description, stock, isActive, req.params.id]
      );
      const [updated] = await query(
        "SELECT id, NAME AS name, category, price, image, description, stock, COALESCE(is_active, 1) AS isActive, created_at AS createdAt FROM products WHERE id = ?",
        [req.params.id]
      );
      res.json({
        success: true,
        message: "Product updated successfully",
        product: { ...updated, price: Number(updated.price), stock: Number(updated.stock), isActive: Number(updated.isActive) === 1 }
      });
    } catch (error) {
      fail(res, error, "Could not update product");
    }
  });

  router.delete("/products/:id", async (req, res) => {
    if (!validId(req.params.id)) return res.status(400).json({ success: false, message: "Invalid product ID" });
    try {
      const existing = await query("SELECT id, NAME AS name FROM products WHERE id = ?", [req.params.id]);
      if (!existing.length) return res.status(404).json({ success: false, message: "Product not found" });

      const [{ orderRefs }] = await query("SELECT COUNT(*) AS orderRefs FROM order_items WHERE product_id = ?", [req.params.id]);
      if (Number(orderRefs) > 0) {
        return res.status(409).json({
          success: false,
          hasOrders: true,
          message: `"${existing[0].name}" appears in ${orderRefs} historical order item(s) and cannot be permanently deleted to protect order records. Edit the product and set it to Hidden instead.`
        });
      }

      await query("DELETE FROM cart WHERE product_id = ?", [req.params.id]);
      await query("DELETE FROM products WHERE id = ?", [req.params.id]);
      res.json({ success: true, message: `"${existing[0].name}" deleted successfully` });
    } catch (error) {
      fail(res, error, "Could not delete product");
    }
  });

  // ===== Order Management =====
  router.get("/orders", async (req, res) => {
    try {
      const search = String(req.query.q || "").trim();
      const status = String(req.query.status || "").trim();
      const paymentMethod = String(req.query.paymentMethod || "").trim();

      const where = [];
      const params = [];

      if (search) {
        where.push("(CAST(o.id AS CHAR) = ? OR u.full_name LIKE ? OR u.email LIKE ? OR o.phone LIKE ?)");
        const like = `%${search}%`;
        params.push(search.replace(/^#/, ""), like, like, like);
      }
      if (status && status !== "all") {
        where.push("o.STATUS = ?");
        params.push(status);
      }
      if (paymentMethod && paymentMethod !== "all") {
        if (paymentMethod === "unspecified") {
          where.push("(o.payment_method IS NULL OR o.payment_method = '')");
        } else {
          where.push("o.payment_method = ?");
          params.push(paymentMethod);
        }
      }

      const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
      const rows = await query(
        `SELECT
          o.id,
          o.user_id AS userId,
          u.full_name AS customerName,
          u.email AS customerEmail,
          u.mobile AS customerMobile,
          o.total_amount AS totalAmount,
          o.address,
          o.phone,
          COALESCE(o.STATUS, 'Pending') AS status,
          COALESCE(o.payment_method, 'Not specified') AS paymentMethod,
          o.created_at AS createdAt,
          COALESCE(SUM(oi.quantity), 0) AS itemCount
         FROM orders o
         JOIN users u ON u.id = o.user_id
         LEFT JOIN order_items oi ON oi.order_id = o.id
         ${whereSql}
         GROUP BY o.id, o.user_id, u.full_name, u.email, u.mobile, o.total_amount, o.address, o.phone, o.STATUS, o.payment_method, o.created_at
         ORDER BY o.created_at DESC, o.id DESC`,
        params
      );

      res.json({
        success: true,
        orders: rows.map((row) => ({
          ...row,
          totalAmount: Number(row.totalAmount),
          itemCount: Number(row.itemCount)
        }))
      });
    } catch (error) {
      fail(res, error, "Could not load orders");
    }
  });

  router.get("/orders/:id", async (req, res) => {
    if (!validId(req.params.id)) return res.status(400).json({ success: false, message: "Invalid order ID" });
    try {
      const orders = await query(
        `SELECT
          o.id,
          o.user_id AS userId,
          u.full_name AS customerName,
          u.email AS customerEmail,
          u.mobile AS customerMobile,
          o.total_amount AS totalAmount,
          o.address,
          o.phone,
          COALESCE(o.STATUS, 'Pending') AS status,
          COALESCE(o.payment_method, 'Not specified') AS paymentMethod,
          o.created_at AS createdAt
         FROM orders o
         JOIN users u ON u.id = o.user_id
         WHERE o.id = ?`,
        [req.params.id]
      );
      if (!orders.length) return res.status(404).json({ success: false, message: "Order not found" });

      const items = await query(
        `SELECT
          oi.id,
          oi.product_id AS productId,
          p.NAME AS productName,
          p.category,
          p.image,
          oi.quantity,
          oi.price
         FROM order_items oi
         JOIN products p ON p.id = oi.product_id
         WHERE oi.order_id = ?
         ORDER BY oi.id ASC`,
        [req.params.id]
      );

      res.json({
        success: true,
        order: {
          ...orders[0],
          totalAmount: Number(orders[0].totalAmount),
          items: items.map((item) => ({
            ...item,
            quantity: Number(item.quantity),
            price: Number(item.price),
            subtotal: Number(item.price) * Number(item.quantity)
          }))
        }
      });
    } catch (error) {
      fail(res, error, "Could not load order details");
    }
  });

  router.patch("/orders/:id/status", async (req, res) => {
    if (!validId(req.params.id)) return res.status(400).json({ success: false, message: "Invalid order ID" });
    const nextStatus = String(req.body.status || "").trim();
    if (!ORDER_STATUSES.includes(nextStatus)) {
      return res.status(400).json({
        success: false,
        message: `Invalid status. Allowed values: ${ADMIN_UPDATABLE_ORDER_STATUSES.join(", ")}`
      });
    }
    try {
      const result = await query("UPDATE orders SET STATUS = ? WHERE id = ?", [nextStatus, req.params.id]);
      if (!result.affectedRows) return res.status(404).json({ success: false, message: "Order not found" });
      res.json({ success: true, message: `Order #${req.params.id} status updated to ${nextStatus}`, status: nextStatus });
    } catch (error) {
      fail(res, error, "Could not update order status");
    }
  });

  // ===== Customer Management =====
  router.get("/customers", async (req, res) => {
    try {
      const search = String(req.query.q || "").trim();
      const status = String(req.query.status || "").trim();

      const where = [];
      const params = [];
      if (search) {
        where.push("(u.full_name LIKE ? OR u.email LIKE ? OR COALESCE(u.mobile, '') LIKE ? OR CAST(u.id AS CHAR) = ?)");
        const like = `%${search}%`;
        params.push(like, like, like, search);
      }
      if (status && status !== "all") {
        where.push("COALESCE(u.account_status, 'Active') = ?");
        params.push(status);
      }
      const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

      const rows = await query(
        `SELECT
          u.id,
          u.full_name AS fullName,
          u.email,
          u.mobile,
          COALESCE(u.account_status, 'Active') AS accountStatus,
          u.created_at AS createdAt,
          COUNT(DISTINCT o.id) AS orderCount,
          COALESCE(SUM(CASE WHEN o.STATUS <> 'Cancelled' THEN o.total_amount ELSE 0 END), 0) AS totalSpent,
          MAX(o.created_at) AS lastOrderAt
         FROM users u
         LEFT JOIN orders o ON o.user_id = u.id
         ${whereSql}
         GROUP BY u.id, u.full_name, u.email, u.mobile, u.account_status, u.created_at
         ORDER BY u.created_at DESC, u.id DESC`,
        params
      );

      res.json({
        success: true,
        customers: rows.map((row) => ({
          ...row,
          orderCount: Number(row.orderCount),
          totalSpent: Number(row.totalSpent)
        }))
      });
    } catch (error) {
      fail(res, error, "Could not load customers");
    }
  });

  router.get("/customers/:id", async (req, res) => {
    if (!validId(req.params.id)) return res.status(400).json({ success: false, message: "Invalid customer ID" });
    try {
      const customers = await query(
        `SELECT
          u.id,
          u.full_name AS fullName,
          u.email,
          u.mobile,
          COALESCE(u.account_status, 'Active') AS accountStatus,
          u.created_at AS createdAt,
          (SELECT COUNT(*) FROM cart WHERE user_id = u.id) AS cartCount
         FROM users u
         WHERE u.id = ?`,
        [req.params.id]
      );
      if (!customers.length) return res.status(404).json({ success: false, message: "Customer not found" });

      const orders = await query(
        `SELECT
          o.id,
          o.total_amount AS totalAmount,
          COALESCE(o.STATUS, 'Pending') AS status,
          COALESCE(o.payment_method, 'Not specified') AS paymentMethod,
          o.created_at AS createdAt,
          COALESCE(SUM(oi.quantity), 0) AS itemCount
         FROM orders o
         LEFT JOIN order_items oi ON oi.order_id = o.id
         WHERE o.user_id = ?
         GROUP BY o.id, o.total_amount, o.STATUS, o.payment_method, o.created_at
         ORDER BY o.created_at DESC, o.id DESC`,
        [req.params.id]
      );

      res.json({
        success: true,
        customer: {
          ...customers[0],
          cartCount: Number(customers[0].cartCount || 0)
        },
        orders: orders.map((order) => ({
          ...order,
          totalAmount: Number(order.totalAmount),
          itemCount: Number(order.itemCount)
        }))
      });
    } catch (error) {
      fail(res, error, "Could not load customer details");
    }
  });

  router.patch("/customers/:id", async (req, res) => {
    if (!validId(req.params.id)) return res.status(400).json({ success: false, message: "Invalid customer ID" });
    const fullName = req.body.fullName !== undefined ? String(req.body.fullName).trim() : undefined;
    const email = req.body.email !== undefined ? String(req.body.email).trim().toLowerCase() : undefined;
    const mobile = req.body.mobile !== undefined ? String(req.body.mobile || "").replace(/\D/g, "") : undefined;
    const accountStatus = req.body.accountStatus !== undefined ? String(req.body.accountStatus).trim() : undefined;

    if (fullName !== undefined && !fullName) return res.status(400).json({ success: false, message: "Full name cannot be empty" });
    if (email !== undefined && !/^\S+@\S+\.\S+$/.test(email)) return res.status(400).json({ success: false, message: "Enter a valid email address" });
    if (mobile !== undefined && mobile !== "" && !/^\d{10,15}$/.test(mobile)) {
      return res.status(400).json({ success: false, message: "Enter a valid 10 to 15 digit mobile number" });
    }
    if (accountStatus !== undefined && !["Active", "Suspended"].includes(accountStatus)) {
      return res.status(400).json({ success: false, message: "Account status must be Active or Suspended" });
    }

    try {
      const existing = await query("SELECT id, full_name, email, mobile, COALESCE(account_status, 'Active') AS account_status FROM users WHERE id = ?", [req.params.id]);
      if (!existing.length) return res.status(404).json({ success: false, message: "Customer not found" });

      const nextName = fullName !== undefined ? fullName : existing[0].full_name;
      const nextEmail = email !== undefined ? email : existing[0].email;
      const nextMobile = mobile !== undefined ? (mobile || null) : existing[0].mobile;
      const nextStatus = accountStatus !== undefined ? accountStatus : existing[0].account_status;

      const dup = await query(
        "SELECT id FROM users WHERE (email = ? OR (? IS NOT NULL AND mobile = ?)) AND id <> ?",
        [nextEmail, nextMobile, nextMobile, req.params.id]
      );
      if (dup.length) {
        return res.status(409).json({ success: false, message: "Email or mobile number is already used by another customer" });
      }

      await query(
        "UPDATE users SET full_name = ?, email = ?, mobile = ?, account_status = ? WHERE id = ?",
        [nextName, nextEmail, nextMobile, nextStatus, req.params.id]
      );
      res.json({
        success: true,
        message: "Customer account updated successfully",
        customer: {
          id: Number(req.params.id),
          fullName: nextName,
          email: nextEmail,
          mobile: nextMobile,
          accountStatus: nextStatus
        }
      });
    } catch (error) {
      fail(res, error, "Could not update customer account");
    }
  });

  // ===== Category Management =====
  router.get("/categories", async (req, res) => {
    try {
      await query(`
        INSERT IGNORE INTO categories (name)
        SELECT DISTINCT category FROM products
        WHERE category IS NOT NULL AND TRIM(category) <> ''
      `);
      const rows = await query(`
        SELECT
          c.id,
          c.name,
          c.description,
          COALESCE(c.is_active, 1) AS isActive,
          c.created_at AS createdAt,
          COUNT(p.id) AS productCount,
          COALESCE(SUM(p.stock), 0) AS totalStock
        FROM categories c
        LEFT JOIN products p ON p.category = c.name
        GROUP BY c.id, c.name, c.description, c.is_active, c.created_at
        ORDER BY c.name ASC
      `);
      res.json({
        success: true,
        categories: rows.map((row) => ({
          ...row,
          isActive: Number(row.isActive) === 1,
          productCount: Number(row.productCount),
          totalStock: Number(row.totalStock)
        }))
      });
    } catch (error) {
      fail(res, error, "Could not load categories");
    }
  });

  router.post("/categories", async (req, res) => {
    const name = String(req.body.name || "").trim();
    const description = String(req.body.description || "").trim() || null;
    const isActive = req.body.isActive === undefined ? 1 : req.body.isActive ? 1 : 0;
    if (!name || name.length > 50) {
      return res.status(400).json({ success: false, message: "Category name is required (max 50 characters)" });
    }
    try {
      const dup = await query("SELECT id FROM categories WHERE LOWER(name) = LOWER(?)", [name]);
      if (dup.length) return res.status(409).json({ success: false, message: "Category already exists" });
      const result = await query("INSERT INTO categories (name, description, is_active) VALUES (?, ?, ?)", [name, description, isActive]);
      res.status(201).json({ success: true, message: "Category created successfully", id: result.insertId });
    } catch (error) {
      fail(res, error, "Could not create category");
    }
  });

  router.put("/categories/:id", async (req, res) => {
    if (!validId(req.params.id)) return res.status(400).json({ success: false, message: "Invalid category ID" });
    const name = String(req.body.name || "").trim();
    const description = req.body.description !== undefined ? String(req.body.description || "").trim() || null : undefined;
    const isActive = req.body.isActive === undefined ? 1 : req.body.isActive ? 1 : 0;
    if (!name || name.length > 50) {
      return res.status(400).json({ success: false, message: "Category name is required (max 50 characters)" });
    }

    const connection = db.promise();
    try {
      await connection.beginTransaction();
      const [existing] = await connection.query("SELECT id, name, description FROM categories WHERE id = ?", [req.params.id]);
      if (!existing.length) {
        await connection.rollback();
        return res.status(404).json({ success: false, message: "Category not found" });
      }
      const [dup] = await connection.query("SELECT id FROM categories WHERE LOWER(name) = LOWER(?) AND id <> ?", [name, req.params.id]);
      if (dup.length) {
        await connection.rollback();
        return res.status(409).json({ success: false, message: "Another category with this name already exists" });
      }

      const oldName = existing[0].name;
      const nextDesc = description !== undefined ? description : existing[0].description;
      await connection.query("UPDATE categories SET name = ?, description = ?, is_active = ? WHERE id = ?", [name, nextDesc, isActive, req.params.id]);
      if (oldName !== name) {
        await connection.query("UPDATE products SET category = ? WHERE category = ?", [name, oldName]);
      }
      await connection.commit();
      res.json({ success: true, message: "Category updated successfully" });
    } catch (error) {
      await connection.rollback();
      fail(res, error, "Could not update category");
    }
  });

  router.delete("/categories/:id", async (req, res) => {
    if (!validId(req.params.id)) return res.status(400).json({ success: false, message: "Invalid category ID" });
    try {
      const rows = await query("SELECT id, name FROM categories WHERE id = ?", [req.params.id]);
      if (!rows.length) return res.status(404).json({ success: false, message: "Category not found" });
      const [{ productCount }] = await query("SELECT COUNT(*) AS productCount FROM products WHERE category = ?", [rows[0].name]);
      if (Number(productCount) > 0) {
        return res.status(409).json({
          success: false,
          message: `Cannot delete "${rows[0].name}" while ${productCount} product(s) belong to it`
        });
      }
      await query("DELETE FROM categories WHERE id = ?", [req.params.id]);
      res.json({ success: true, message: "Category deleted successfully" });
    } catch (error) {
      fail(res, error, "Could not delete category");
    }
  });

  // ===== Inventory Management =====
  router.get("/inventory", async (req, res) => {
    try {
      const search = String(req.query.q || "").trim();
      const filter = String(req.query.filter || "all").trim();
      const where = [];
      const params = [];

      if (search) {
        where.push("(NAME LIKE ? OR category LIKE ? OR CAST(id AS CHAR) = ?)");
        const like = `%${search}%`;
        params.push(like, like, search);
      }
      if (filter === "low") where.push("stock BETWEEN 1 AND 5");
      else if (filter === "out") where.push("stock <= 0");
      else if (filter === "healthy") where.push("stock > 5");

      const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
      const items = await query(
        `SELECT id, NAME AS name, category, price, image, stock, COALESCE(is_active, 1) AS isActive
         FROM products
         ${whereSql}
         ORDER BY stock ASC, id ASC`,
        params
      );
      const [summary] = await query(`
        SELECT
          COUNT(*) AS totalSkus,
          COALESCE(SUM(stock), 0) AS totalUnits,
          SUM(CASE WHEN stock BETWEEN 1 AND 5 THEN 1 ELSE 0 END) AS lowStock,
          SUM(CASE WHEN stock <= 0 THEN 1 ELSE 0 END) AS outOfStock,
          COALESCE(SUM(price * stock), 0) AS inventoryValue
        FROM products
      `);

      res.json({
        success: true,
        summary: {
          totalSkus: Number(summary.totalSkus || 0),
          totalUnits: Number(summary.totalUnits || 0),
          lowStock: Number(summary.lowStock || 0),
          outOfStock: Number(summary.outOfStock || 0),
          inventoryValue: Number(summary.inventoryValue || 0)
        },
        items: items.map((item) => ({
          ...item,
          price: Number(item.price),
          stock: Number(item.stock),
          isActive: Number(item.isActive) === 1
        }))
      });
    } catch (error) {
      fail(res, error, "Could not load inventory");
    }
  });

  router.patch("/inventory/:id", async (req, res) => {
    if (!validId(req.params.id)) return res.status(400).json({ success: false, message: "Invalid product ID" });
    const stock = Number(req.body.stock);
    const hasActive = req.body.isActive !== undefined;
    if (!Number.isInteger(stock) || stock < 0) {
      return res.status(400).json({ success: false, message: "Stock must be a non-negative whole number" });
    }
    try {
      const result = hasActive
        ? await query("UPDATE products SET stock = ?, is_active = ? WHERE id = ?", [stock, req.body.isActive ? 1 : 0, req.params.id])
        : await query("UPDATE products SET stock = ? WHERE id = ?", [stock, req.params.id]);
      if (!result.affectedRows) return res.status(404).json({ success: false, message: "Product not found" });
      res.json({ success: true, message: "Inventory updated successfully" });
    } catch (error) {
      fail(res, error, "Could not update inventory");
    }
  });

  // ===== Contact Messages =====
  router.get("/messages", async (req, res) => {
    try {
      const search = String(req.query.q || "").trim();
      const status = String(req.query.status || "").trim();
      const where = [];
      const params = [];
      if (search) {
        where.push("(name LIKE ? OR email LIKE ? OR subject LIKE ? OR message LIKE ?)");
        const like = `%${search}%`;
        params.push(like, like, like, like);
      }
      if (status && status !== "all") {
        where.push("status = ?");
        params.push(status);
      }
      const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
      const rows = await query(
        `SELECT id, name, email, phone, subject, message, status, admin_notes AS adminNotes, created_at AS createdAt
         FROM contact_messages
         ${whereSql}
         ORDER BY created_at DESC, id DESC`,
        params
      );
      res.json({ success: true, messages: rows });
    } catch (error) {
      fail(res, error, "Could not load contact messages");
    }
  });

  router.patch("/messages/:id", async (req, res) => {
    if (!validId(req.params.id)) return res.status(400).json({ success: false, message: "Invalid message ID" });
    const status = req.body.status !== undefined ? String(req.body.status).trim() : undefined;
    const adminNotes = req.body.adminNotes !== undefined ? String(req.body.adminNotes || "").trim() : undefined;
    if (status !== undefined && !MESSAGE_STATUSES.includes(status)) {
      return res.status(400).json({ success: false, message: "Status must be Unread, Read, or Replied" });
    }
    try {
      const existing = await query("SELECT id, status, admin_notes FROM contact_messages WHERE id = ?", [req.params.id]);
      if (!existing.length) return res.status(404).json({ success: false, message: "Message not found" });
      await query(
        "UPDATE contact_messages SET status = ?, admin_notes = ? WHERE id = ?",
        [
          status !== undefined ? status : existing[0].status,
          adminNotes !== undefined ? adminNotes : existing[0].admin_notes,
          req.params.id
        ]
      );
      res.json({ success: true, message: "Inquiry updated successfully" });
    } catch (error) {
      fail(res, error, "Could not update contact message");
    }
  });

  router.delete("/messages/:id", async (req, res) => {
    if (!validId(req.params.id)) return res.status(400).json({ success: false, message: "Invalid message ID" });
    try {
      const result = await query("DELETE FROM contact_messages WHERE id = ?", [req.params.id]);
      if (!result.affectedRows) return res.status(404).json({ success: false, message: "Message not found" });
      res.json({ success: true, message: "Inquiry deleted successfully" });
    } catch (error) {
      fail(res, error, "Could not delete contact message");
    }
  });

  // ===== Newsletter Subscribers =====
  router.get("/subscribers", async (req, res) => {
    try {
      const search = String(req.query.q || "").trim();
      const rows = search
        ? await query(
            "SELECT id, email, subscribed_at AS subscribedAt FROM newsletter_subscribers WHERE email LIKE ? ORDER BY subscribed_at DESC, id DESC",
            [`%${search}%`]
          )
        : await query("SELECT id, email, subscribed_at AS subscribedAt FROM newsletter_subscribers ORDER BY subscribed_at DESC, id DESC");
      res.json({ success: true, subscribers: rows });
    } catch (error) {
      fail(res, error, "Could not load newsletter subscribers");
    }
  });

  router.post("/subscribers", async (req, res) => {
    const email = String(req.body.email || "").trim().toLowerCase();
    if (!email || !/^\S+@\S+\.\S+$/.test(email)) {
      return res.status(400).json({ success: false, message: "Enter a valid email address" });
    }
    try {
      const dup = await query("SELECT id FROM newsletter_subscribers WHERE email = ?", [email]);
      if (dup.length) return res.status(409).json({ success: false, message: "Email is already subscribed" });
      const result = await query("INSERT INTO newsletter_subscribers (email) VALUES (?)", [email]);
      res.status(201).json({ success: true, message: "Subscriber added successfully", id: result.insertId });
    } catch (error) {
      fail(res, error, "Could not add subscriber");
    }
  });

  router.delete("/subscribers/:id", async (req, res) => {
    if (!validId(req.params.id)) return res.status(400).json({ success: false, message: "Invalid subscriber ID" });
    try {
      const result = await query("DELETE FROM newsletter_subscribers WHERE id = ?", [req.params.id]);
      if (!result.affectedRows) return res.status(404).json({ success: false, message: "Subscriber not found" });
      res.json({ success: true, message: "Subscriber removed successfully" });
    } catch (error) {
      fail(res, error, "Could not remove subscriber");
    }
  });

  // ===== Admin Profile =====
  router.put("/profile", async (req, res) => {
    const fullName = String(req.body.fullName || "").trim();
    const email = String(req.body.email || "").trim().toLowerCase();
    const currentPassword = String(req.body.currentPassword || "");
    const newPassword = String(req.body.newPassword || "");

    if (!fullName || !/^\S+@\S+\.\S+$/.test(email)) {
      return res.status(400).json({ success: false, message: "Valid full name and email are required" });
    }
    if (newPassword && newPassword.length < 8) {
      return res.status(400).json({ success: false, message: "New password must be at least 8 characters" });
    }

    try {
      const dup = await query("SELECT id FROM admins WHERE email = ? AND id <> ?", [email, req.admin.id]);
      if (dup.length) return res.status(409).json({ success: false, message: "Email already in use by another admin" });

      if (newPassword) {
        if (!currentPassword) {
          return res.status(400).json({ success: false, message: "Current password is required to set a new password" });
        }
        const [adminRow] = await query("SELECT password_hash FROM admins WHERE id = ?", [req.admin.id]);
        if (!adminRow || !(await passwordMatches(currentPassword, adminRow.password_hash))) {
          return res.status(401).json({ success: false, message: "Current password is incorrect" });
        }
        const nextHash = await hashPassword(newPassword);
        await query("UPDATE admins SET full_name = ?, email = ?, password_hash = ? WHERE id = ?", [
          fullName,
          email,
          nextHash,
          req.admin.id
        ]);
      } else {
        await query("UPDATE admins SET full_name = ?, email = ? WHERE id = ?", [fullName, email, req.admin.id]);
      }

      res.json({
        success: true,
        message: "Administrator profile updated successfully",
        admin: {
          id: req.admin.id,
          fullName,
          email,
          role: req.admin.role,
          lastLoginAt: req.admin.lastLoginAt,
          createdAt: req.admin.createdAt
        }
      });
    } catch (error) {
      fail(res, error, "Could not update administrator profile");
    }
  });

  return { router, ensureAdminSchema };
}

module.exports = createAdminModule;
