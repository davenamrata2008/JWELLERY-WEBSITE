# LuxuryJewels — Jewellery Storefront & Atelier Admin Panel

A full-stack luxury jewellery e-commerce web application built with an HTML/CSS/JavaScript customer storefront, a bespoke **Atelier Admin Panel** (`/admin`), a **Node.js + Express 5 REST API**, and a **MySQL / MariaDB** database (`jewellery_db`).

---

## Customer Website Features

- **Home & Curated Showcases:** Responsive landing page (`homepage.html`) plus category showcases for necklaces, rings, earrings, and brand story/designers (`about.html`).
- **Live Product Catalog (`shop.html`):** Fetches active products and stock availability directly from MySQL via `GET /api/products`.
- **Customer Authentication & Profile (`login.html`, `profile.html`):** Sign-up and sign-in with salted `scrypt` password hashing, profile editing, and live customer order status tracking synchronized with admin fulfillment updates.
- **Shopping Cart & Checkout (`cart.html`):** Add/update/remove cart items, transactional order placement (`POST /api/orders`) with stock deduction, and downloadable **PDF invoices** powered by jsPDF.
- **Newsletter & Contact Support:** Storefront newsletter sign-up (`POST /api/newsletter`) and customer contact message submission (`POST /api/contact`).

## Admin Panel Features (`/admin`)

- **Boutique Dashboard:** Real-time MySQL KPIs (Total Revenue, Total Orders, Total Products, Total Customers, Pending Orders, Completed Orders), Monthly Revenue & Order Status charts (Chart.js + SVG fallback), Recent Orders, and Best-Selling Products.
- **Product Management:** View, search, filter, sort, add, edit, archive/delete (with foreign-key order history protection), upload local product images (`img/uploads/`), or pick from the existing media gallery.
- **Order Management:** Inspect order details, customer info, and payment methods; update fulfillment status (`Pending`, `Processing`, `Shipped`, `Delivered`, `Cancelled`).
- **Customer Management:** Search registered customers, inspect order history, and toggle `Active` / `Suspended` account status.
- **Additional Sections:** Category Management, Inventory Stock Editor, Contact Messages Inbox with admin notes, Newsletter Subscribers list + CSV export, and Admin Profile / Password management with `HttpOnly` signed session cookies.

---

## Technologies Used

- **Frontend:** HTML5, CSS3, Vanilla JavaScript, Chart.js, jsPDF, AOS, Remixicon, Google Fonts (`Playfair Display`, `Inter`)
- **Backend:** Node.js, Express 5 (`express`), `mysql2`, `cors`, `dotenv`, Node `crypto` (`scrypt`, HMAC-SHA256 sessions)
- **Database:** MySQL 8+ / MariaDB 10.4+ (XAMPP compatible)

---

## Folder Structure

```text
.
├── backend/
│   ├── adminRoutes.js       # Protected Admin APIs, upload handler & schema initializer
│   ├── db.js                # MySQL connection loaded from environment variables
│   ├── server.js            # Express server, static asset hosting & storefront APIs
│   ├── package.json         # Backend dependencies & npm scripts
│   ├── package-lock.json
│   └── .env.example         # Backend environment template (copy to backend/.env)
├── database/
│   └── jewellery_db_sample.sql  # Sanitized database structure & sample catalog data
├── frontend/
│   ├── admin.html           # Admin Panel shell & sign-in view
│   ├── admin.css            # Champagne Gold & Ivory Admin Studio stylesheet
│   ├── admin.js             # Dashboard charts, CRUD modals, filters & auth client
│   ├── app.js               # Customer storefront API integration & PDF invoice generator
│   ├── homepage.html        # Storefront landing page
│   ├── shop.html            # Live catalog page
│   ├── login.html           # Customer registration & login page
│   ├── cart.html            # Cart, checkout & invoice view
│   ├── profile.html         # Customer profile & live order history
│   ├── about.html           # Brand & designers page
│   ├── necklace.html        # Necklace showcase
│   ├── ring.html            # Ring showcase
│   ├── earrings.html        # Earrings showcase
│   ├── style.css            # Storefront styles
│   ├── package.json
│   ├── package-lock.json
│   └── img/                 # Storefront & product images
├── .env.example             # Root environment template
├── .gitignore               # Excludes .env, node_modules, logs, caches, ZIPs & temp files
├── package-lock.json
└── README.md
```

---

## Installation & Local Setup

### Prerequisites
- **Node.js** v18 or higher (`node -v`)
- **MySQL 8+** or **MariaDB 10.4+** (for example via **XAMPP**)

### 1. Clone the Repository
```bash
git clone <your-repository-url>
cd "JWELLERY WEBSITE"
```

### 2. Database Setup (`jewellery_db`)
1. Start **MySQL** (e.g., click **Start** beside MySQL in **XAMPP Control Panel**).
2. Import the sanitized schema and sample catalog from `database/jewellery_db_sample.sql`:
   - **Option A — phpMyAdmin:** Open `http://localhost/phpmyadmin`, go to **Import**, select `database/jewellery_db_sample.sql`, and click **Go**.
   - **Option B — Command Line:**
     ```bash
     mysql -u root -p < database/jewellery_db_sample.sql
     ```
     *(Omit `-p` on a default local XAMPP installation with no root password.)*

> `database/jewellery_db_sample.sql` contains table schemas for all 10 tables plus sample jewellery categories and catalog products. It intentionally omits customer personal data, passwords, and admin sessions.

### 3. Environment Configuration
1. Copy `backend/.env.example` to `backend/.env`:
   - **PowerShell / Windows:**
     ```powershell
     copy backend\.env.example backend\.env
     ```
   - **macOS / Linux:**
     ```bash
     cp backend/.env.example backend/.env
     ```
2. Edit `backend/.env` with your local configuration:
   - `PORT=5000` *(if you change this port, update `API_URL` in `frontend/app.js` to match)*
   - `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME=jewellery_db`
   - `ADMIN_SESSION_SECRET` — generate a strong 64-character secret:
     ```bash
     node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
     ```
   - `ADMIN_BOOTSTRAP_EMAIL`, `ADMIN_BOOTSTRAP_NAME`, `ADMIN_BOOTSTRAP_PASSWORD` (8+ characters) — automatically creates your first administrator account in `jewellery_db.admins` when the table is empty.

> Never commit `backend/.env` or real credentials. `.gitignore` automatically excludes `.env` and `.env.*` while preserving `.env.example`.

### 4. Install Dependencies
```bash
cd backend
npm install
```

### 5. Commands to Run Backend, Frontend & Admin
The Express server in `backend/` serves both the REST APIs and the static `frontend/` application together:

```bash
cd backend
npm start
```
*(Or use `npm run dev` during development for auto-reload with `node --watch`.)*

Once running (`Server running on http://localhost:5000` and `MySQL connected successfully!`), open:
- **Customer Storefront:** `http://localhost:5000/homepage.html`
- **Customer Shop Catalog:** `http://localhost:5000/shop.html`
- **Customer Profile & Order History:** `http://localhost:5000/profile.html`
- **Admin Panel:** `http://localhost:5000/admin`
