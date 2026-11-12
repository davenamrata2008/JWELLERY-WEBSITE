const express = require("express");
const cors = require("cors");
const path = require("path");
const crypto = require("crypto");
const { promisify } = require("util");
try { require("dotenv").config({ path: path.join(__dirname, ".env"), quiet: true }); } catch (_) {}
const db = require("./db");
const createAdminModule = require("./adminRoutes");

const app = express();
const scrypt = promisify(crypto.scrypt);
const PORT = process.env.PORT || 5000;

app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: "6mb" }));
app.use(express.static(path.join(__dirname, "../frontend")));

// Inserts the shop products only when their names are not already in MySQL.
const productsToSeed = [
  ["Diamond Necklace", "Necklace", 95000, "img/s1.avif", "Elegant diamond necklace for special occasions."], ["Gold Earrings", "Earrings", 75000, "img/s2.avif", "Traditional handcrafted gold earrings."], ["Platinum Ring", "Ring", 62000, "img/s3.avif", "Elegant platinum ring with diamond stones."], ["Gold Bangles", "Bangles", 80000, "img/s4.avif", "Beautifully designed 22K gold bangles."], ["Diamond Bracelet", "Bracelet", 78500, "img/s5.avif", "Stylish bracelet with pure diamonds."], ["Emerald Pendant", "Pendant", 86500, "img/s6.avif", "Luxury emerald pendant with gold chain."], ["Ruby Ring", "Ring", 90000, "img/s7.avif", "Elegant ruby ring in 18K gold."], ["Silver Earrings", "Earrings", 76000, "img/s8.avif", "Modern silver earrings with crystal design."], ["Rose Gold Bangle", "Bangles", 93000, "img/s9.avif", "Stylish rose gold bangle with a smooth finish."], ["Sapphire Bracelet", "Bracelet", 64000, "img/s10.avif", "Exclusive sapphire bracelet for elegant looks."], ["Pearl Necklace", "Necklace", 46500, "img/s11.avif", "Classic pearl necklace for timeless beauty."], ["Diamond Ring", "Ring", 67000, "img/s12.avif", "Perfectly cut diamond ring in white gold."]
];

const query = (sql, values = []) => new Promise((resolve, reject) => db.query(sql, values, (error, results) => error ? reject(error) : resolve(results)));
const validId = (value) => Number.isInteger(Number(value)) && Number(value) > 0;
const fail = (res, error, message = "Something went wrong") => { console.error(error.message); res.status(500).json({ success: false, message }); };

// Minimal, safe schema additions required for profile and demo payment choices.
async function ensureColumn(table, column, definition) {
  const columns = await query("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?", [table, column]);
  if (!columns.length) await query(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  return `scrypt:${salt}:${(await scrypt(password, salt, 64)).toString("hex")}`;
}
async function passwordMatches(password, stored) {
  if (!stored.startsWith("scrypt:")) return password === stored; // Allows legacy accounts to log in.
  const [, salt, savedHash] = stored.split(":");
  const calculatedHash = (await scrypt(password, salt, 64)).toString("hex");
  return crypto.timingSafeEqual(Buffer.from(savedHash, "hex"), Buffer.from(calculatedHash, "hex"));
}
async function seedProducts() {
  const [{ cnt }] = await query("SELECT COUNT(*) AS cnt FROM products");
  if (Number(cnt) > 0) return;
  for (const product of productsToSeed) await query("INSERT INTO products (NAME, category, price, image, description, stock) SELECT ?, ?, ?, ?, ?, 10 WHERE NOT EXISTS (SELECT 1 FROM products WHERE NAME = ?)", [...product, product[0]]);
}

const adminModule = createAdminModule({ db, query, validId, fail, ensureColumn, hashPassword, passwordMatches });
app.get("/admin", (req, res) => {
  if (req.path === "/admin/") return res.redirect(301, "/admin");
  res.sendFile(path.join(__dirname, "../frontend/admin.html"));
});
app.use("/api/admin", adminModule.router);

app.get("/", (req, res) => res.send("Jewellery Backend is running!"));
app.get("/api/products", async (req, res) => {
  try { res.json({ success: true, products: await query("SELECT id, NAME AS name, category, price, image, description, stock FROM products WHERE COALESCE(is_active, 1) = 1 ORDER BY id") }); }
  catch (error) { fail(res, error, "Could not load products"); }
});
app.get("/api/products/:id", async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ success: false, message: "Invalid product ID" });
  try { const products = await query("SELECT id, NAME AS name, category, price, image, description, stock FROM products WHERE id = ? AND COALESCE(is_active, 1) = 1", [req.params.id]); products.length ? res.json({ success: true, product: products[0] }) : res.status(404).json({ success: false, message: "Product not found" }); }
  catch (error) { fail(res, error, "Could not load product"); }
});
app.post(["/api/auth/signup", "/api/signup"], async (req, res) => {
  const { fullName, mobile, email, password } = req.body;
  const cleanMobile = String(mobile || "").replace(/\D/g, "");
  if (!fullName?.trim() || !email?.trim() || !password || !cleanMobile) return res.status(400).json({ success: false, message: "Full name, mobile number, email, and password are required" });
  if (!/^\d{10,15}$/.test(cleanMobile)) return res.status(400).json({ success: false, message: "Enter a valid 10 to 15 digit mobile number" });
  if (!/^\S+@\S+\.\S+$/.test(email) || password.length < 6) return res.status(400).json({ success: false, message: "Enter a valid email and a password with at least 6 characters" });
  try { const cleanEmail = email.trim().toLowerCase(); if ((await query("SELECT id FROM users WHERE email = ? OR mobile = ?", [cleanEmail, cleanMobile])).length) return res.status(409).json({ success: false, message: "An account already exists with this email or mobile number" }); const result = await query("INSERT INTO users (full_name, mobile, email, PASSWORD) VALUES (?, ?, ?, ?)", [fullName.trim(), cleanMobile, cleanEmail, await hashPassword(password)]); res.status(201).json({ success: true, message: "Account created successfully! Welcome to our jewellery store 💎", user: { id: result.insertId, fullName: fullName.trim(), mobile: cleanMobile, email: cleanEmail } }); }
  catch (error) { fail(res, error, "Could not create account"); }
});
app.post(["/api/auth/login", "/api/login"], async (req, res) => {
  const { email, password } = req.body;
  if (!email?.trim() || !password) return res.status(400).json({ success: false, message: "Email and password are required" });
  try { const users = await query("SELECT id, full_name, mobile, email, PASSWORD, COALESCE(account_status, 'Active') AS account_status FROM users WHERE email = ?", [email.trim().toLowerCase()]); if (!users.length || !(await passwordMatches(password, users[0].PASSWORD))) return res.status(401).json({ success: false, message: "Incorrect email or password" }); if (users[0].account_status === "Suspended") return res.status(403).json({ success: false, message: "Your account has been suspended. Please contact support." }); const user = users[0]; res.json({ success: true, message: "Login successful! Welcome back ✨", user: { id: user.id, fullName: user.full_name, mobile: user.mobile, email: user.email } }); }
  catch (error) { fail(res, error, "Could not log in"); }
});
app.get("/api/profile/:userId", async (req, res) => {
  if (!validId(req.params.userId)) return res.status(400).json({ success: false, message: "Invalid user ID" });
  try { const users = await query("SELECT id, full_name AS fullName, mobile, email FROM users WHERE id = ?", [req.params.userId]); users.length ? res.json({ success: true, user: users[0] }) : res.status(404).json({ success: false, message: "User not found" }); }
  catch (error) { fail(res, error, "Could not load profile"); }
});
app.put("/api/profile/:userId", async (req, res) => {
  const { fullName, mobile, email, password } = req.body, cleanMobile = String(mobile || "").replace(/\D/g, ""), cleanEmail = String(email || "").trim().toLowerCase();
  if (!validId(req.params.userId) || !fullName?.trim() || !/^\d{10,15}$/.test(cleanMobile) || !/^\S+@\S+\.\S+$/.test(cleanEmail)) return res.status(400).json({ success: false, message: "Enter a valid name, mobile number, and email" });
  if (password && password.length < 6) return res.status(400).json({ success: false, message: "New password must be at least 6 characters" });
  try { const duplicate = await query("SELECT id FROM users WHERE (email = ? OR mobile = ?) AND id != ?", [cleanEmail, cleanMobile, req.params.userId]); if (duplicate.length) return res.status(409).json({ success: false, message: "This email or mobile number is already in use" }); const values = [fullName.trim(), cleanMobile, cleanEmail]; let sql = "UPDATE users SET full_name = ?, mobile = ?, email = ?"; if (password) { sql += ", PASSWORD = ?"; values.push(await hashPassword(password)); } values.push(req.params.userId); await query(`${sql} WHERE id = ?`, values); res.json({ success: true, message: "Profile updated successfully ✨", user: { id: Number(req.params.userId), fullName: fullName.trim(), mobile: cleanMobile, email: cleanEmail } }); }
  catch (error) { fail(res, error, "Could not update profile"); }
});
app.get("/api/cart/:userId", async (req, res) => {
  if (!validId(req.params.userId)) return res.status(400).json({ success: false, message: "Invalid user ID" });
  try { const items = await query("SELECT cart.id, cart.product_id AS productId, cart.quantity, products.NAME AS name, products.price, products.image FROM cart JOIN products ON products.id = cart.product_id WHERE cart.user_id = ? ORDER BY cart.id DESC", [req.params.userId]); res.json({ success: true, items, total: items.reduce((sum, item) => sum + Number(item.price) * item.quantity, 0) }); }
  catch (error) { fail(res, error, "Could not load cart"); }
});
app.post("/api/cart", async (req, res) => {
  const { userId, productId, quantity = 1 } = req.body;
  if (!validId(userId) || !validId(productId) || !Number.isInteger(Number(quantity)) || Number(quantity) < 1) return res.status(400).json({ success: false, message: "Valid user, product, and quantity are required" });
  try { const productRows = await query("SELECT id, stock, COALESCE(is_active, 1) AS isActive FROM products WHERE id = ?", [productId]); if (!productRows.length || Number(productRows[0].isActive) !== 1) return res.status(404).json({ success: false, message: "Product not found" }); if (Number(productRows[0].stock) <= 0) return res.status(400).json({ success: false, message: "This product is currently out of stock" }); const existing = await query("SELECT id FROM cart WHERE user_id = ? AND product_id = ?", [userId, productId]); if (existing.length) await query("UPDATE cart SET quantity = quantity + ? WHERE id = ?", [Number(quantity), existing[0].id]); else await query("INSERT INTO cart (user_id, product_id, quantity) VALUES (?, ?, ?)", [userId, productId, Number(quantity)]); res.status(201).json({ success: true, message: "Product added to cart" }); }
  catch (error) { fail(res, error, "Could not add product to cart"); }
});
app.put("/api/cart/:id", async (req, res) => {
  if (!validId(req.params.id) || !Number.isInteger(Number(req.body.quantity)) || Number(req.body.quantity) < 1) return res.status(400).json({ success: false, message: "A valid cart item and quantity are required" });
  try { const result = await query("UPDATE cart SET quantity = ? WHERE id = ?", [Number(req.body.quantity), req.params.id]); result.affectedRows ? res.json({ success: true, message: "Cart quantity updated" }) : res.status(404).json({ success: false, message: "Cart item not found" }); }
  catch (error) { fail(res, error, "Could not update cart"); }
});
app.delete("/api/cart/:id", async (req, res) => { try { const result = await query("DELETE FROM cart WHERE id = ?", [req.params.id]); result.affectedRows ? res.json({ success: true, message: "Product removed from cart" }) : res.status(404).json({ success: false, message: "Cart item not found" }); } catch (error) { fail(res, error, "Could not remove product"); } });
app.post(["/api/checkout", "/api/orders"], async (req, res) => {
  const { userId, cartItemIds, paymentMethod } = req.body;
  const allowedPayments = ["Cash on Delivery", "UPI", "Credit/Debit Card"];
  if (!validId(userId) || !Array.isArray(cartItemIds) || !cartItemIds.length) return res.status(400).json({ success: false, message: "Please select the product(s) you want to order" });
  if (!allowedPayments.includes(paymentMethod)) return res.status(400).json({ success: false, message: "Please select a payment method" });
  const ids = [...new Set(cartItemIds.map(Number))].filter(validId), connection = db.promise();
  if (!ids.length) return res.status(400).json({ success: false, message: "Invalid selected products" });
  try { await connection.beginTransaction(); const marks = ids.map(() => "?").join(","); const [items] = await connection.query(`SELECT cart.id AS cartId, cart.product_id AS productId, cart.quantity, products.NAME AS name, products.price FROM cart JOIN products ON products.id = cart.product_id WHERE cart.user_id = ? AND cart.id IN (${marks}) FOR UPDATE`, [userId, ...ids]); if (items.length !== ids.length) { await connection.rollback(); return res.status(400).json({ success: false, message: "Some selected products are no longer in your cart" }); } const total = items.reduce((sum, item) => sum + Number(item.price) * item.quantity, 0); const [userRows] = await connection.query("SELECT full_name AS fullName, mobile, email FROM users WHERE id = ?", [userId]); const [order] = await connection.query("INSERT INTO orders (user_id, total_amount, address, phone, STATUS, payment_method) VALUES (?, ?, ?, ?, ?, ?)", [userId, total, "Not provided", userRows[0].mobile || "Not provided", "Placed", paymentMethod]); for (const item of items) { await connection.query("INSERT INTO order_items (order_id, product_id, quantity, price) VALUES (?, ?, ?, ?)", [order.insertId, item.productId, item.quantity, item.price]); await connection.query("UPDATE products SET stock = GREATEST(stock - ?, 0) WHERE id = ?", [item.quantity, item.productId]); } await connection.query(`DELETE FROM cart WHERE user_id = ? AND id IN (${marks})`, [userId, ...ids]); await connection.commit(); res.status(201).json({ success: true, message: "Order Confirmed! 💎✨", order: { id: order.insertId, date: new Date().toISOString(), status: "Placed", customer: userRows[0], paymentMethod, items, total } }); }
  catch (error) { await connection.rollback(); fail(res, error, "Could not place order"); }
});
app.get("/api/customer/orders/:userId", async (req, res) => {
  if (!validId(req.params.userId)) return res.status(400).json({ success: false, message: "Invalid user ID" });
  try {
    const orders = await query(
      `SELECT orders.id, orders.created_at AS date, orders.total_amount AS total, COALESCE(orders.STATUS, 'Pending') AS status, COALESCE(orders.payment_method, 'Not specified') AS paymentMethod
       FROM orders
       WHERE orders.user_id = ?
       ORDER BY orders.created_at DESC, orders.id DESC`,
      [req.params.userId]
    );
    const items = await query(
      `SELECT order_items.order_id AS orderId, products.NAME AS name, order_items.quantity, order_items.price
       FROM order_items
       JOIN orders ON orders.id = order_items.order_id
       JOIN products ON products.id = order_items.product_id
       WHERE orders.user_id = ?
       ORDER BY order_items.id ASC`,
      [req.params.userId]
    );
    const itemsByOrder = {};
    for (const item of items) {
      if (!itemsByOrder[item.orderId]) itemsByOrder[item.orderId] = [];
      itemsByOrder[item.orderId].push(item);
    }
    res.json({
      success: true,
      orders: orders.map((order) => ({ ...order, total: Number(order.total), items: itemsByOrder[order.id] || [] }))
    });
  } catch (error) {
    fail(res, error, "Could not load customer orders");
  }
});
// Saved order records, rather than the current cart, are the invoice source of truth.
app.get("/api/orders/:orderId", async (req, res) => {
  const userId = Number(req.query.userId);
  if (!validId(req.params.orderId) || !validId(userId)) return res.status(400).json({ success: false, message: "Invalid order request" });
  try { const orders = await query("SELECT orders.id, orders.created_at AS date, orders.total_amount AS total, COALESCE(orders.STATUS, 'Pending') AS status, orders.payment_method AS paymentMethod, users.full_name AS fullName, users.mobile, users.email FROM orders JOIN users ON users.id = orders.user_id WHERE orders.id = ? AND orders.user_id = ?", [req.params.orderId, userId]); if (!orders.length) return res.status(404).json({ success: false, message: "Order not found" }); const items = await query("SELECT products.NAME AS name, order_items.price, order_items.quantity FROM order_items JOIN products ON products.id = order_items.product_id WHERE order_items.order_id = ? ORDER BY order_items.id", [req.params.orderId]); res.json({ success: true, order: { ...orders[0], items } }); }
  catch (error) { fail(res, error, "Could not load invoice"); }
});
app.post("/api/newsletter", async (req, res) => { const email = req.body.email?.trim().toLowerCase(); if (!email || !/^\S+@\S+\.\S+$/.test(email)) return res.status(400).json({ success: false, message: "Please enter a valid email" }); try { await query("INSERT INTO newsletter_subscribers (email) VALUES (?)", [email]); res.status(201).json({ success: true, message: "Thank you for subscribing!" }); } catch (error) { if (error.code === "ER_DUP_ENTRY") return res.status(409).json({ success: false, message: "This email is already subscribed" }); fail(res, error, "Could not subscribe email"); } });
app.post("/api/contact", async (req, res) => {
  const name = String(req.body.name || "").trim();
  const email = String(req.body.email || "").trim().toLowerCase();
  const phone = String(req.body.phone || "").trim() || null;
  const subject = String(req.body.subject || "General Inquiry").trim();
  const message = String(req.body.message || "").trim();
  if (!name || !/^\S+@\S+\.\S+$/.test(email) || !message) {
    return res.status(400).json({ success: false, message: "Name, valid email, and message are required" });
  }
  try {
    const result = await query(
      "INSERT INTO contact_messages (name, email, phone, subject, message) VALUES (?, ?, ?, ?, ?)",
      [name, email, phone, subject, message]
    );
    res.status(201).json({ success: true, message: "Thank you! Your inquiry has been received.", id: result.insertId });
  } catch (error) {
    fail(res, error, "Could not submit contact message");
  }
});
app.use((req, res) => res.status(404).json({ success: false, message: "Route not found" }));

Promise.all([
  ensureColumn("users", "mobile", "VARCHAR(20) NULL UNIQUE"),
  ensureColumn("orders", "payment_method", "VARCHAR(50) NULL")
]).then(seedProducts).then(() => adminModule.ensureAdminSchema()).then(() => app.listen(PORT, () => console.log(`Server running on http://localhost:${PORT}`))).catch((error) => { console.error("Could not prepare database:", error.message); process.exit(1); });
