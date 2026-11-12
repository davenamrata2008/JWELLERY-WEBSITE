(() => {
  const ORDER_STATUS_OPTIONS = ["Pending", "Placed", "Processing", "Shipped", "Delivered", "Cancelled"];
  const PAGE_SIZE = 8;

  const SECTION_META = {
    dashboard: {
      title: "Dashboard",
      subtitle: "Live boutique revenue, order flow & collection insights"
    },
    products: {
      title: "Product Management",
      subtitle: "Manage jewellery pieces, pricing, images, and storefront visibility"
    },
    categories: {
      title: "Category Management",
      subtitle: "Organize jewellery collections synchronized with product listings"
    },
    inventory: {
      title: "Inventory Management",
      subtitle: "Monitor stock levels, low-stock alerts, and immediate SKU updates"
    },
    orders: {
      title: "Order Management",
      subtitle: "Track customer orders, inspect line items, and update fulfillment status"
    },
    customers: {
      title: "Customer Management",
      subtitle: "Inspect registered clients, purchase history, and account status"
    },
    messages: {
      title: "Contact Messages",
      subtitle: "Review customer inquiries and track response notes"
    },
    subscribers: {
      title: "Newsletter Subscribers",
      subtitle: "Manage promotional mailing list members and export contacts"
    },
    profile: {
      title: "Admin Profile",
      subtitle: "Manage your administrator identity and sign-in password"
    }
  };

  const state = {
    admin: null,
    activeSection: "dashboard",
    dashboard: null,
    products: [],
    productViewMode: "table",
    productPage: 1,
    categories: [],
    inventory: { summary: null, items: [] },
    orders: [],
    orderPage: 1,
    customers: [],
    customerPage: 1,
    messages: [],
    subscribers: [],
    galleryImages: [],
    charts: {
      sales: null,
      status: null
    }
  };

  // ===== Utilities =====
  const $ = (id) => document.getElementById(id);

  function esc(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatINR(amount) {
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency: "INR",
      maximumFractionDigits: 0
    }).format(Number(amount || 0));
  }

  function formatDate(dateInput, includeTime = true) {
    if (!dateInput) return "—";
    const d = new Date(dateInput);
    if (Number.isNaN(d.getTime())) return "—";
    return includeTime
      ? d.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })
      : d.toLocaleDateString("en-IN", { dateStyle: "medium" });
  }

  function getInitials(name) {
    const parts = String(name || "A").trim().split(/\s+/).filter(Boolean);
    return parts.slice(0, 2).map((p) => p[0].toUpperCase()).join("") || "A";
  }

  function normalizeImgSrc(src) {
    const raw = String(src || "").trim();
    if (!raw) return "/img/s1.avif";
    if (/^(https?:\/\/|data:image\/|\/)/i.test(raw)) return raw;
    return `/${raw}`;
  }

  function statusBadgeClass(status) {
    switch (String(status || "")) {
      case "Delivered":
      case "Active":
      case "Replied":
      case "In Stock":
        return "badge-success";
      case "Pending":
      case "Placed":
      case "Processing":
      case "Low Stock":
      case "Unread":
        return "badge-warning";
      case "Shipped":
      case "Read":
        return "badge-info";
      case "Cancelled":
      case "Suspended":
      case "Out of Stock":
      case "Hidden":
        return "badge-danger";
      default:
        return "badge-neutral";
    }
  }

  function showToast(message, type = "success") {
    const stack = $("toastStack");
    const toast = document.createElement("div");
    toast.className = `toast ${type === "error" ? "error" : ""}`;
    toast.innerHTML = `
      <i class="${type === "error" ? "ri-error-warning-line" : "ri-checkbox-circle-line"}"></i>
      <span>${esc(message)}</span>
    `;
    stack.appendChild(toast);
    setTimeout(() => toast.remove(), 3800);
  }

  async function api(path, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (options.body && !headers["Content-Type"]) {
      headers["Content-Type"] = "application/json";
    }
    const response = await fetch(`/api/admin${path}`, {
      credentials: "same-origin",
      ...options,
      headers
    });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401 && !path.startsWith("/auth/login")) {
      showAuthView();
      throw new Error(data.message || "Your admin session expired. Please sign in again.");
    }
    if (!response.ok) {
      const err = new Error(data.message || "Request failed");
      err.status = response.status;
      err.payload = data;
      throw err;
    }
    return data;
  }

  function debounce(fn, delay = 250) {
    let timer;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), delay);
    };
  }

  // ===== Modal Helpers =====
  function openModal(title, bodyHtml, maxWidth = 720) {
    $("modalTitle").textContent = title;
    $("modalBody").innerHTML = bodyHtml;
    $("modalDialog").style.maxWidth = `${maxWidth}px`;
    $("modalBackdrop").hidden = false;
  }

  function closeModal() {
    $("modalBackdrop").hidden = true;
    $("modalBody").innerHTML = "";
  }

  function openConfirmModal({ title, message, confirmLabel = "Confirm", danger = false, onConfirm }) {
    openModal(
      title,
      `
        <p style="margin:0;line-height:1.6;color:var(--charcoal-soft)">${esc(message)}</p>
        <div class="modal-actions">
          <button type="button" id="confirmCancelBtn" class="btn btn-outline">Cancel</button>
          <button type="button" id="confirmProceedBtn" class="btn ${danger ? "btn-danger-outline" : "btn-primary"}">${esc(confirmLabel)}</button>
        </div>
      `,
      460
    );
    $("confirmCancelBtn").onclick = closeModal;
    $("confirmProceedBtn").onclick = async () => {
      const btn = $("confirmProceedBtn");
      btn.disabled = true;
      try {
        await onConfirm();
        closeModal();
      } catch (err) {
        showToast(err.message, "error");
        btn.disabled = false;
      }
    };
  }

  // ===== Auth & Shell State =====
  function showAuthView(errorMsg = "") {
    state.admin = null;
    $("appShell").hidden = true;
    $("authView").hidden = false;
    $("authErrorBox").hidden = !errorMsg;
    if (errorMsg) $("authErrorBox").textContent = errorMsg;
  }

  function updateAdminChrome() {
    if (!state.admin) return;
    const initials = getInitials(state.admin.fullName);
    $("topAdminInitials").textContent = initials;
    $("topAdminName").textContent = state.admin.fullName;
    $("topAdminRole").textContent = state.admin.role || "Store Administrator";
    $("profileLargeInitials").textContent = initials;
    $("profileDisplayName").textContent = state.admin.fullName;
    $("profileDisplayRole").textContent = state.admin.role || "Store Administrator";
    $("profileMetaTimes").textContent = `Last sign-in: ${formatDate(state.admin.lastLoginAt)}`;
    $("adminProfileName").value = state.admin.fullName || "";
    $("adminProfileEmail").value = state.admin.email || "";

    const hour = new Date().getHours();
    const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
    $("welcomeHeading").textContent = `${greeting}, ${state.admin.fullName}`;
    $("welcomeDateText").textContent = `${new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" })} — Synchronized live with jewellery_db.`;
  }

  async function showAppShell(admin) {
    state.admin = admin;
    $("authView").hidden = true;
    $("appShell").hidden = false;
    updateAdminChrome();
    await loadAllInitialData();
    const hashSection = location.hash.replace("#", "");
    await switchSection(SECTION_META[hashSection] ? hashSection : "dashboard");
  }

  async function checkSession() {
    try {
      const data = await api("/auth/me");
      await showAppShell(data.admin);
    } catch (_) {
      showAuthView();
    }
  }

  async function handleLogout() {
    try {
      await api("/auth/logout", { method: "POST" });
    } catch (_) {
      // Clear local shell regardless
    }
    showToast("Signed out safely");
    showAuthView();
    $("adminLoginPassword").value = "";
  }

  async function loadAllInitialData() {
    await Promise.all([loadDashboard(), loadCategories(), loadGalleryImages()]);
  }

  // ===== Navigation =====
  async function switchSection(section) {
    if (!SECTION_META[section]) section = "dashboard";
    state.activeSection = section;
    if (location.hash !== `#${section}`) history.replaceState(null, "", `#${section}`);

    document.querySelectorAll(".nav-item[data-section]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.section === section);
    });
    document.querySelectorAll(".admin-section").forEach((el) => {
      el.hidden = el.id !== `section-${section}`;
    });

    $("pageTitle").textContent = SECTION_META[section].title;
    $("pageSubtitle").textContent = SECTION_META[section].subtitle;
    closeMobileSidebar();

    if (section === "dashboard") await loadDashboard();
    else if (section === "products") await loadProducts();
    else if (section === "categories") await loadCategories();
    else if (section === "inventory") await loadInventory();
    else if (section === "orders") await loadOrders();
    else if (section === "customers") await loadCustomers();
    else if (section === "messages") await loadMessages();
    else if (section === "subscribers") await loadSubscribers();
    else if (section === "profile") updateAdminChrome();
  }

  function closeMobileSidebar() {
    $("sidebar").classList.remove("open");
    $("sidebarBackdrop").classList.remove("show");
  }

  // ===== Dashboard =====
  async function loadDashboard() {
    if (!$("kpiGrid").innerHTML) {
      $("kpiGrid").innerHTML = Array(6).fill('<div class="skeleton-block"></div>').join("");
    }
    const data = await api("/dashboard");
    state.dashboard = data;
    const m = data.metrics;

    $("kpiGrid").innerHTML = [
      {
        label: "Total Revenue",
        value: formatINR(m.totalRevenue),
        foot: m.cancelledOrders ? `${m.cancelledOrders} cancelled excluded` : "From verified non-cancelled orders",
        icon: "ri-money-rupee-circle-line"
      },
      {
        label: "Total Orders",
        value: m.totalOrders,
        foot: `${m.pendingOrders} awaiting completion`,
        icon: "ri-shopping-bag-3-line"
      },
      {
        label: "Total Products",
        value: m.totalProducts,
        foot: m.lowStockCount ? `${m.lowStockCount} low stock SKU(s)` : "All pieces healthy stock",
        icon: "ri-sparkling-2-line"
      },
      {
        label: "Total Customers",
        value: m.totalCustomers,
        foot: `${m.subscriberCount} newsletter subscriber(s)`,
        icon: "ri-group-line"
      },
      {
        label: "Pending Orders",
        value: m.pendingOrders,
        foot: "Placed, Pending, Processing & Shipped",
        icon: "ri-time-line"
      },
      {
        label: "Completed Orders",
        value: m.completedOrders,
        foot: "Delivered to customers",
        icon: "ri-checkbox-circle-line"
      }
    ]
      .map(
        (card) => `
        <article class="kpi-card">
          <div>
            <span class="kpi-label">${esc(card.label)}</span>
            <div class="kpi-value">${esc(card.value)}</div>
            <span class="kpi-foot">${esc(card.foot)}</span>
          </div>
          <span class="kpi-icon"><i class="${esc(card.icon)}"></i></span>
        </article>
      `
      )
      .join("");

    // Sidebar badges & notifications
    const lowStockBadge = $("navLowStockBadge");
    lowStockBadge.hidden = m.lowStockCount === 0;
    lowStockBadge.textContent = m.lowStockCount;

    const pendingOrderBadge = $("navPendingOrderBadge");
    pendingOrderBadge.hidden = m.pendingOrders === 0;
    pendingOrderBadge.textContent = m.pendingOrders;

    const unreadMsgBadge = $("navUnreadMsgBadge");
    unreadMsgBadge.hidden = m.unreadMessagesCount === 0;
    unreadMsgBadge.textContent = m.unreadMessagesCount;

    renderNotifications(data.notifications);
    renderCharts(data);
    renderRecentOrders(data.recentOrders);
    renderBestSellers(data.bestSellingProducts);
  }

  function renderNotifications(notifications) {
    const items = [];
    if (notifications.pendingOrderCount > 0) {
      items.push({
        icon: "ri-shopping-bag-3-line",
        title: `${notifications.pendingOrderCount} active order(s)`,
        desc: "Review orders awaiting processing or delivery.",
        section: "orders"
      });
    }
    if (notifications.lowStockProducts.length > 0) {
      const names = notifications.lowStockProducts.map((p) => `${p.name} (${p.stock})`).join(", ");
      items.push({
        icon: "ri-alert-line",
        title: `${notifications.lowStockProducts.length} low / out-of-stock piece(s)`,
        desc: names,
        section: "inventory"
      });
    }
    if (notifications.unreadMessagesCount > 0) {
      items.push({
        icon: "ri-mail-unread-line",
        title: `${notifications.unreadMessagesCount} unread inquiry message(s)`,
        desc: "Open Contact Messages to respond.",
        section: "messages"
      });
    }

    $("notifDot").hidden = items.length === 0;
    $("notifTotalLabel").textContent = items.length ? `${items.length} alert(s)` : "All clear";
    $("notifList").innerHTML = items.length
      ? items
          .map(
            (item) => `
          <button type="button" class="notif-item" data-notif-section="${esc(item.section)}">
            <i class="${esc(item.icon)}"></i>
            <div>
              <strong style="display:block;font-size:.85rem">${esc(item.title)}</strong>
              <span class="small-meta">${esc(item.desc)}</span>
            </div>
          </button>
        `
          )
          .join("")
      : '<div class="empty-state" style="padding:18px"><p style="margin:0">Everything looks balanced right now.</p></div>';

    $("notifList").querySelectorAll("[data-notif-section]").forEach((btn) => {
      btn.onclick = () => {
        $("notifDropdown").hidden = true;
        switchSection(btn.dataset.notifSection);
      };
    });
  }

  function renderCharts(data) {
    const sales = data.monthlySales || [];
    const statuses = data.statusDistribution || [];
    $("salesPeriodTag").textContent = sales.length ? `${sales.length} Active Period(s)` : "No Sales Yet";

    const statusColors = {
      Delivered: "#2d7a53",
      Shipped: "#3f6ea6",
      Processing: "#b5852b",
      Placed: "#c5a253",
      Pending: "#d6ba78",
      Cancelled: "#a8444c"
    };

    if (typeof Chart !== "undefined") {
      $("monthlySalesFallback").hidden = true;
      $("orderStatusFallback").hidden = true;
      $("monthlySalesCanvas").hidden = false;
      $("orderStatusCanvas").hidden = false;

      if (state.charts.sales) state.charts.sales.destroy();
      if (state.charts.status) state.charts.status.destroy();

      state.charts.sales = new Chart($("monthlySalesCanvas").getContext("2d"), {
        type: "bar",
        data: {
          labels: sales.length ? sales.map((s) => s.monthLabel) : ["No Orders"],
          datasets: [
            {
              label: "Revenue (INR)",
              data: sales.length ? sales.map((s) => s.revenue) : [0],
              backgroundColor: "rgba(197, 162, 83, 0.78)",
              borderColor: "#a58032",
              borderWidth: 1,
              borderRadius: 10,
              maxBarThickness: 56,
              yAxisID: "y"
            },
            {
              label: "Orders",
              data: sales.length ? sales.map((s) => s.orderCount) : [0],
              type: "line",
              borderColor: "#1f1f23",
              backgroundColor: "#1f1f23",
              tension: 0.35,
              pointRadius: 5,
              yAxisID: "y1"
            }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { labels: { color: "#3a393f", usePointStyle: true } },
            tooltip: {
              callbacks: {
                label(ctx) {
                  return ctx.datasetIndex === 0
                    ? ` Revenue: ${formatINR(ctx.parsed.y)}`
                    : ` Orders: ${ctx.parsed.y}`;
                }
              }
            }
          },
          scales: {
            x: { grid: { display: false }, ticks: { color: "#767063" } },
            y: {
              beginAtZero: true,
              ticks: { color: "#767063", callback: (v) => `₹${Number(v).toLocaleString("en-IN")}` },
              grid: { color: "#efe9dc" }
            },
            y1: {
              beginAtZero: true,
              position: "right",
              grid: { drawOnChartArea: false },
              ticks: { stepSize: 1, color: "#767063" }
            }
          }
        }
      });

      state.charts.status = new Chart($("orderStatusCanvas").getContext("2d"), {
        type: "doughnut",
        data: {
          labels: statuses.length ? statuses.map((s) => s.status) : ["No Orders"],
          datasets: [
            {
              data: statuses.length ? statuses.map((s) => s.count) : [1],
              backgroundColor: statuses.length
                ? statuses.map((s) => statusColors[s.status] || "#b6ab96")
                : ["#efe9dc"],
              borderWidth: 2,
              borderColor: "#fcfbf8"
            }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: "66%",
          plugins: { legend: { display: false } }
        }
      });
    } else {
      // Graceful non-CDN fallback
      $("monthlySalesCanvas").hidden = true;
      $("orderStatusCanvas").hidden = true;
      $("monthlySalesFallback").hidden = false;
      $("orderStatusFallback").hidden = false;
      const maxRev = Math.max(1, ...sales.map((s) => s.revenue));
      $("monthlySalesFallback").innerHTML = sales.length
        ? sales
            .map(
              (s) => `
            <div class="fallback-bar-row">
              <span>${esc(s.monthLabel)}</span>
              <div class="fallback-bar-track"><div class="fallback-bar-fill" style="width:${Math.round((s.revenue / maxRev) * 100)}%"></div></div>
              <strong class="num-col">${esc(formatINR(s.revenue))}</strong>
            </div>
          `
            )
            .join("")
        : '<div class="empty-state">No sales recorded yet.</div>';

      const maxCnt = Math.max(1, ...statuses.map((s) => s.count));
      $("orderStatusFallback").innerHTML = statuses
        .map(
          (s) => `
          <div class="fallback-bar-row">
            <span>${esc(s.status)}</span>
            <div class="fallback-bar-track"><div class="fallback-bar-fill" style="width:${Math.round((s.count / maxCnt) * 100)}%;background:${statusColors[s.status] || "#c5a253"}"></div></div>
            <strong class="num-col">${esc(s.count)} order(s)</strong>
          </div>
        `
        )
        .join("");
    }

    $("statusLegend").innerHTML = statuses
      .map(
        (s) => `
        <span class="legend-item">
          <span class="legend-dot" style="background:${statusColors[s.status] || "#b6ab96"}"></span>
          <span>${esc(s.status)}: <strong>${esc(s.count)}</strong></span>
        </span>
      `
      )
      .join("");
  }

  function renderRecentOrders(orders) {
    if (!orders.length) {
      $("recentOrdersTableWrap").innerHTML = `
        <div class="empty-state">
          <i class="ri-shopping-bag-3-line"></i>
          <h4>No orders placed yet</h4>
          <p>Customer checkouts will appear here automatically.</p>
        </div>
      `;
      return;
    }

    $("recentOrdersTableWrap").innerHTML = `
      <table class="data-table">
        <thead>
          <tr>
            <th>Order</th>
            <th>Customer</th>
            <th>Items</th>
            <th>Total</th>
            <th>Status</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          ${orders
            .map(
              (o) => `
            <tr>
              <td class="num-col"><strong>#${esc(o.id)}</strong></td>
              <td>
                <div>${esc(o.customerName)}</div>
                <small class="muted-text">${esc(formatDate(o.createdAt, false))}</small>
              </td>
              <td class="num-col">${esc(o.itemCount)}</td>
              <td class="num-col"><strong>${esc(formatINR(o.totalAmount))}</strong></td>
              <td><span class="status-badge ${statusBadgeClass(o.status)}">${esc(o.status)}</span></td>
              <td>
                <button type="button" class="btn btn-ghost btn-sm" data-view-order="${esc(o.id)}">Inspect</button>
              </td>
            </tr>
          `
            )
            .join("")}
        </tbody>
      </table>
    `;

    $("recentOrdersTableWrap").querySelectorAll("[data-view-order]").forEach((btn) => {
      btn.onclick = () => openOrderDetailModal(Number(btn.dataset.viewOrder));
    });
  }

  function renderBestSellers(items) {
    if (!items.length) {
      $("bestSellersList").innerHTML = `
        <div class="empty-state">
          <i class="ri-award-line"></i>
          <h4>No sales recorded yet</h4>
          <p>Best-selling jewellery items will populate from order history.</p>
        </div>
      `;
      return;
    }

    $("bestSellersList").innerHTML = items
      .map(
        (item) => `
        <div class="best-seller-row">
          <img src="${esc(normalizeImgSrc(item.image))}" alt="${esc(item.name)}" />
          <div class="best-seller-info">
            <strong>${esc(item.name)}</strong>
            <small>${esc(item.category)} · Stock: ${esc(item.stock)}</small>
          </div>
          <div class="best-seller-stats">
            <strong>${esc(formatINR(item.revenue))}</strong>
            <small>${esc(item.unitsSold)} sold</small>
          </div>
        </div>
      `
      )
      .join("");
  }

  // ===== Gallery Images =====
  async function loadGalleryImages() {
    const data = await api("/images");
    state.galleryImages = data.images || [];
  }

  // ===== Products Management =====
  async function loadProducts() {
    $("productsContent").innerHTML = '<div class="skeleton-block"></div>';
    const params = new URLSearchParams({
      q: $("productSearchInput").value.trim(),
      category: $("productCategoryFilter").value,
      stockFilter: $("productStockFilter").value,
      sort: $("productSortSelect").value
    });
    const data = await api(`/products?${params.toString()}`);
    state.products = data.products || [];
    state.productPage = 1;
    renderProducts();
  }

  function renderProducts() {
    const total = state.products.length;
    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (state.productPage > totalPages) state.productPage = totalPages;
    const start = (state.productPage - 1) * PAGE_SIZE;
    const slice = state.products.slice(start, start + PAGE_SIZE);

    if (!total) {
      $("productsContent").innerHTML = `
        <div class="empty-state">
          <i class="ri-sparkling-2-line"></i>
          <h4>No matching products</h4>
          <p>Try adjusting search filters or add a new jewellery piece.</p>
        </div>
      `;
      $("productsPagination").innerHTML = "";
      return;
    }

    if (state.productViewMode === "grid") {
      $("productsContent").innerHTML = `
        <div class="products-card-grid">
          ${slice
            .map((p) => {
              const badge = !p.isActive
                ? { text: "Hidden", cls: "badge-danger" }
                : p.stock <= 0
                ? { text: "Out of Stock", cls: "badge-danger" }
                : p.stock <= 5
                ? { text: `Low (${p.stock})`, cls: "badge-warning" }
                : { text: `Stock: ${p.stock}`, cls: "badge-success" };
              return `
                <article class="admin-product-card">
                  <div class="admin-product-media">
                    <img src="${esc(normalizeImgSrc(p.image))}" alt="${esc(p.name)}" />
                    <span class="status-badge ${badge.cls}">${esc(badge.text)}</span>
                  </div>
                  <div class="admin-product-body">
                    <span class="eyebrow">${esc(p.category)}</span>
                    <h4>${esc(p.name)}</h4>
                    <p>${esc(p.description || "No description provided.")}</p>
                    <div class="admin-product-meta">
                      <span class="price-tag">${esc(formatINR(p.price))}</span>
                      <small class="muted-text">${esc(p.unitsSold)} sold</small>
                    </div>
                  </div>
                  <div class="admin-product-foot">
                    <button type="button" class="btn btn-outline btn-sm" style="flex:1" data-edit-product="${esc(p.id)}">
                      <i class="ri-edit-line"></i> Edit
                    </button>
                    <button type="button" class="btn btn-danger-outline btn-sm" data-delete-product="${esc(p.id)}">
                      <i class="ri-delete-bin-line"></i>
                    </button>
                  </div>
                </article>
              `;
            })
            .join("")}
        </div>
      `;
    } else {
      $("productsContent").innerHTML = `
        <div class="table-responsive">
          <table class="data-table">
            <thead>
              <tr>
                <th>ID</th>
                <th>Piece</th>
                <th>Category</th>
                <th>Price</th>
                <th>Stock</th>
                <th>Store Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${slice
                .map((p) => {
                  const statusLabel = !p.isActive ? "Hidden" : p.stock <= 0 ? "Out of Stock" : p.stock <= 5 ? "Low Stock" : "In Stock";
                  return `
                    <tr>
                      <td class="num-col">#${esc(p.id)}</td>
                      <td>
                        <div class="product-cell">
                          <img class="product-thumb" src="${esc(normalizeImgSrc(p.image))}" alt="${esc(p.name)}" />
                          <div>
                            <strong>${esc(p.name)}</strong>
                            <div class="small-meta">${esc((p.description || "").slice(0, 62))}${(p.description || "").length > 62 ? "..." : ""}</div>
                          </div>
                        </div>
                      </td>
                      <td>${esc(p.category)}</td>
                      <td class="num-col"><strong>${esc(formatINR(p.price))}</strong></td>
                      <td class="num-col">${esc(p.stock)}</td>
                      <td><span class="status-badge ${statusBadgeClass(statusLabel)}">${esc(statusLabel)}</span></td>
                      <td>
                        <div class="row-actions">
                          <button type="button" class="btn btn-outline btn-sm" data-edit-product="${esc(p.id)}">
                            <i class="ri-edit-line"></i> Edit
                          </button>
                          <button type="button" class="btn btn-danger-outline btn-sm" data-delete-product="${esc(p.id)}">
                            <i class="ri-delete-bin-line"></i> Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  `;
                })
                .join("")}
            </tbody>
          </table>
        </div>
      `;
    }

    $("productsContent").querySelectorAll("[data-edit-product]").forEach((btn) => {
      const id = Number(btn.dataset.editProduct);
      const product = state.products.find((p) => p.id === id);
      btn.onclick = () => openProductModal(product);
    });

    $("productsContent").querySelectorAll("[data-delete-product]").forEach((btn) => {
      const id = Number(btn.dataset.deleteProduct);
      const product = state.products.find((p) => p.id === id);
      btn.onclick = () => confirmDeleteProduct(product);
    });

    renderPagination("productsPagination", state.productPage, total, PAGE_SIZE, (page) => {
      state.productPage = page;
      renderProducts();
    });
  }

  function openProductModal(product = null) {
    const isEdit = Boolean(product);
    const categoriesList = [...new Set([
      ...state.categories.map((c) => c.name),
      ...(product?.category ? [product.category] : [])
    ])].sort();

    const currentImg = product?.image || state.galleryImages[0] || "img/s1.avif";

    openModal(
      isEdit ? `Edit Product — ${product.name}` : "Add New Jewellery Product",
      `
        <form id="productModalForm" class="stack-form">
          <div class="form-grid-2">
            <div class="field-group">
              <label for="prodName">Product Name</label>
              <input type="text" id="prodName" value="${esc(product?.name || "")}" placeholder="e.g. Heritage Polki Choker" required />
            </div>
            <div class="field-group">
              <label for="prodCategory">Category</label>
              <select id="prodCategory" required>
                ${categoriesList.map((cat) => `<option value="${esc(cat)}" ${cat === product?.category ? "selected" : ""}>${esc(cat)}</option>`).join("")}
              </select>
            </div>
          </div>

          <div class="form-grid-2">
            <div class="field-group">
              <label for="prodPrice">Price (INR ₹)</label>
              <input type="number" id="prodPrice" min="1" step="0.01" value="${esc(product?.price || "")}" placeholder="75000" required />
            </div>
            <div class="field-group">
              <label for="prodStock">Stock Quantity</label>
              <input type="number" id="prodStock" min="0" step="1" value="${esc(product?.stock ?? 10)}" required />
            </div>
          </div>

          <div class="field-group">
            <label>Product Image (Upload New, Pick Gallery, or Path)</label>
            <div class="image-upload-panel">
              <div class="image-preview-box">
                <img id="prodImagePreview" src="${esc(normalizeImgSrc(currentImg))}" alt="Preview" />
              </div>
              <div style="display:grid;gap:8px;min-width:0">
                <input type="text" id="prodImageInput" value="${esc(currentImg)}" placeholder="img/s1.avif" required />
                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
                  <label class="btn btn-outline btn-sm" style="cursor:pointer;margin:0">
                    <i class="ri-upload-2-line"></i> Upload Image
                    <input type="file" id="prodImageFileInput" accept="image/png,image/jpeg,image/webp,image/avif,image/gif" hidden />
                  </label>
                  <span class="small-meta" id="uploadImageStatus">Max 3 MB</span>
                </div>
                <div class="gallery-strip" id="galleryPickerStrip">
                  ${state.galleryImages
                    .map(
                      (img) => `
                    <button type="button" class="gallery-thumb-btn ${img === currentImg ? "selected" : ""}" data-pick-img="${esc(img)}" title="${esc(img)}">
                      <img src="${esc(normalizeImgSrc(img))}" alt="${esc(img)}" />
                    </button>
                  `
                    )
                    .join("")}
                </div>
              </div>
            </div>
          </div>

          <div class="field-group">
            <label for="prodDescription">Description</label>
            <textarea id="prodDescription" rows="3" placeholder="Craftsmanship, purity, stones, and occasion notes...">${esc(product?.description || "")}</textarea>
          </div>

          <div class="field-group">
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer">
              <input type="checkbox" id="prodIsActive" style="width:auto" ${product?.isActive !== false ? "checked" : ""} />
              <span>Visible on Customer Storefront (<code>shop.html</code>)</span>
            </label>
          </div>

          <div class="modal-actions">
            <button type="button" id="prodCancelBtn" class="btn btn-outline">Cancel</button>
            <button type="submit" id="prodSubmitBtn" class="btn btn-primary">
              <i class="ri-save-3-line"></i> ${isEdit ? "Save Changes" : "Create Product"}
            </button>
          </div>
        </form>
      `
    );

    $("prodCancelBtn").onclick = closeModal;
    $("prodImageInput").oninput = () => {
      $("prodImagePreview").src = normalizeImgSrc($("prodImageInput").value);
    };

    const bindGalleryStripClicks = () => {
      $("galleryPickerStrip")?.querySelectorAll("[data-pick-img]").forEach((btn) => {
        btn.onclick = () => {
          const imgPath = btn.dataset.pickImg;
          $("prodImageInput").value = imgPath;
          $("prodImagePreview").src = normalizeImgSrc(imgPath);
          $("galleryPickerStrip").querySelectorAll(".gallery-thumb-btn").forEach((b) => b.classList.remove("selected"));
          btn.classList.add("selected");
        };
      });
    };
    bindGalleryStripClicks();

    $("prodImageFileInput").onchange = async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      $("uploadImageStatus").textContent = "Uploading...";
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const uploaded = await api("/upload-image", {
            method: "POST",
            body: JSON.stringify({ filename: file.name, dataUrl: reader.result })
          });
          $("prodImageInput").value = uploaded.imagePath;
          $("prodImagePreview").src = normalizeImgSrc(uploaded.imagePath);
          $("uploadImageStatus").textContent = "Uploaded cleanly";
          await loadGalleryImages();
          if ($("galleryPickerStrip")) {
            $("galleryPickerStrip").innerHTML = state.galleryImages
              .map(
                (img) => `
              <button type="button" class="gallery-thumb-btn ${img === uploaded.imagePath ? "selected" : ""}" data-pick-img="${esc(img)}" title="${esc(img)}">
                <img src="${esc(normalizeImgSrc(img))}" alt="${esc(img)}" />
              </button>
            `
              )
              .join("");
            bindGalleryStripClicks();
          }
          showToast("Image uploaded");
        } catch (err) {
          $("uploadImageStatus").textContent = err.message;
          showToast(err.message, "error");
        }
      };
      reader.readAsDataURL(file);
    };

    $("productModalForm").onsubmit = async (e) => {
      e.preventDefault();
      const btn = $("prodSubmitBtn");
      btn.disabled = true;
      const payload = {
        name: $("prodName").value.trim(),
        category: $("prodCategory").value,
        price: Number($("prodPrice").value),
        stock: Number($("prodStock").value),
        image: $("prodImageInput").value.trim(),
        description: $("prodDescription").value.trim(),
        isActive: $("prodIsActive").checked
      };

      try {
        if (isEdit) {
          await api(`/products/${product.id}`, { method: "PUT", body: JSON.stringify(payload) });
          showToast("Product updated and synced to storefront");
        } else {
          await api("/products", { method: "POST", body: JSON.stringify(payload) });
          showToast("New product added and live on storefront");
        }
        closeModal();
        await Promise.all([loadProducts(), loadCategories(), loadDashboard()]);
      } catch (err) {
        showToast(err.message, "error");
        btn.disabled = false;
      }
    };
  }

  function confirmDeleteProduct(product) {
    openConfirmModal({
      title: `Delete "${product.name}"?`,
      message: "This will permanently remove the product from jewellery_db. Products referenced in customer orders are protected and can be hidden instead.",
      confirmLabel: "Delete Product",
      danger: true,
      onConfirm: async () => {
        try {
          await api(`/products/${product.id}`, { method: "DELETE" });
          showToast(`Deleted "${product.name}"`);
          await Promise.all([loadProducts(), loadCategories(), loadDashboard()]);
        } catch (err) {
          if (err.status === 409 && err.payload?.hasOrders) {
            setTimeout(() => {
              openConfirmModal({
                title: "Historical Order Protection",
                message: `${err.message} Would you like to hide "${product.name}" from the storefront instead?`,
                confirmLabel: "Hide from Storefront",
                onConfirm: async () => {
                  await api(`/products/${product.id}`, {
                    method: "PUT",
                    body: JSON.stringify({
                      name: product.name,
                      category: product.category,
                      price: product.price,
                      stock: product.stock,
                      image: product.image,
                      description: product.description,
                      isActive: false
                    })
                  });
                  showToast(`"${product.name}" hidden from storefront`);
                  await Promise.all([loadProducts(), loadDashboard()]);
                }
              });
            }, 80);
            return;
          }
          throw err;
        }
      }
    });
  }

  // ===== Categories Management =====
  async function loadCategories() {
    const data = await api("/categories");
    state.categories = data.categories || [];
    const current = $("productCategoryFilter").value || "all";
    $("productCategoryFilter").innerHTML = [
      '<option value="all">All Categories</option>',
      ...state.categories.map((c) => `<option value="${esc(c.name)}">${esc(c.name)}</option>`)
    ].join("");
    $("productCategoryFilter").value = state.categories.some((c) => c.name === current) ? current : "all";

    if (state.activeSection === "categories") renderCategories();
  }

  function renderCategories() {
    if (!state.categories.length) {
      $("categoriesGrid").innerHTML = `
        <div class="card empty-state" style="grid-column:1/-1">
          <i class="ri-shapes-line"></i>
          <h4>No categories defined</h4>
          <p>Add a jewellery category to organize products.</p>
        </div>
      `;
      return;
    }

    $("categoriesGrid").innerHTML = state.categories
      .map(
        (cat) => `
        <article class="category-card">
          <div class="category-card-top">
            <div>
              <h4>${esc(cat.name)}</h4>
              <p class="muted-text">${esc(cat.description || "Curated LuxuryJewels collection category.")}</p>
            </div>
            <span class="status-badge ${cat.isActive ? "badge-success" : "badge-neutral"}">${cat.isActive ? "Active" : "Inactive"}</span>
          </div>
          <div class="category-stats">
            <span><i class="ri-sparkling-2-line"></i> ${esc(cat.productCount)} product(s)</span>
            <span><i class="ri-archive-stack-line"></i> ${esc(cat.totalStock)} unit(s)</span>
          </div>
          <div class="row-actions" style="margin-top:auto;padding-top:6px">
            <button type="button" class="btn btn-outline btn-sm" data-edit-cat="${esc(cat.id)}">
              <i class="ri-edit-line"></i> Edit
            </button>
            <button type="button" class="btn btn-danger-outline btn-sm" data-delete-cat="${esc(cat.id)}">
              <i class="ri-delete-bin-line"></i> Delete
            </button>
          </div>
        </article>
      `
      )
      .join("");

    $("categoriesGrid").querySelectorAll("[data-edit-cat]").forEach((btn) => {
      const cat = state.categories.find((c) => c.id === Number(btn.dataset.editCat));
      btn.onclick = () => openCategoryModal(cat);
    });

    $("categoriesGrid").querySelectorAll("[data-delete-cat]").forEach((btn) => {
      const cat = state.categories.find((c) => c.id === Number(btn.dataset.deleteCat));
      btn.onclick = () =>
        openConfirmModal({
          title: `Delete category "${cat.name}"?`,
          message: "Categories can be removed when no products are assigned to them.",
          confirmLabel: "Delete Category",
          danger: true,
          onConfirm: async () => {
            await api(`/categories/${cat.id}`, { method: "DELETE" });
            showToast("Category removed");
            await loadCategories();
          }
        });
    });
  }

  function openCategoryModal(cat = null) {
    const isEdit = Boolean(cat);
    openModal(
      isEdit ? `Edit Category — ${cat.name}` : "Add New Category",
      `
        <form id="categoryModalForm" class="stack-form">
          <div class="field-group">
            <label for="catName">Category Name</label>
            <input type="text" id="catName" value="${esc(cat?.name || "")}" maxlength="50" required />
          </div>
          <div class="field-group">
            <label for="catDescription">Description (Optional)</label>
            <textarea id="catDescription" rows="2" placeholder="Describe this collection...">${esc(cat?.description || "")}</textarea>
          </div>
          <div class="field-group">
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer">
              <input type="checkbox" id="catIsActive" style="width:auto" ${cat?.isActive !== false ? "checked" : ""} />
              <span>Active category</span>
            </label>
          </div>
          <div class="modal-actions">
            <button type="button" id="catCancelBtn" class="btn btn-outline">Cancel</button>
            <button type="submit" id="catSubmitBtn" class="btn btn-primary">${isEdit ? "Save Category" : "Create Category"}</button>
          </div>
        </form>
      `,
      480
    );

    $("catCancelBtn").onclick = closeModal;
    $("categoryModalForm").onsubmit = async (e) => {
      e.preventDefault();
      const btn = $("catSubmitBtn");
      btn.disabled = true;
      const payload = {
        name: $("catName").value.trim(),
        description: $("catDescription").value.trim(),
        isActive: $("catIsActive").checked
      };
      try {
        if (isEdit) {
          await api(`/categories/${cat.id}`, { method: "PUT", body: JSON.stringify(payload) });
          showToast("Category updated");
        } else {
          await api("/categories", { method: "POST", body: JSON.stringify(payload) });
          showToast("Category created");
        }
        closeModal();
        await Promise.all([loadCategories(), loadProducts()]);
      } catch (err) {
        showToast(err.message, "error");
        btn.disabled = false;
      }
    };
  }

  // ===== Inventory Management =====
  async function loadInventory() {
    const params = new URLSearchParams({
      q: $("inventorySearchInput").value.trim(),
      filter: $("inventoryFilterSelect").value
    });
    const data = await api(`/inventory?${params.toString()}`);
    state.inventory = data;
    const s = data.summary;

    $("inventorySummaryGrid").innerHTML = [
      { label: "Total SKUs", value: s.totalSkus, icon: "ri-barcode-box-line" },
      { label: "Total Units", value: s.totalUnits, icon: "ri-archive-stack-line" },
      { label: "Low Stock (1–5)", value: s.lowStock, icon: "ri-error-warning-line" },
      { label: "Stock Valuation", value: formatINR(s.inventoryValue), icon: "ri-safe-2-line" }
    ]
      .map(
        (c) => `
        <article class="kpi-card">
          <div>
            <span class="kpi-label">${esc(c.label)}</span>
            <div class="kpi-value" style="font-size:1.35rem">${esc(c.value)}</div>
          </div>
          <span class="kpi-icon"><i class="${esc(c.icon)}"></i></span>
        </article>
      `
      )
      .join("");

    if (!data.items.length) {
      $("inventoryTableWrap").innerHTML = `
        <div class="empty-state">
          <i class="ri-archive-stack-line"></i>
          <h4>No matching inventory items</h4>
        </div>
      `;
      return;
    }

    $("inventoryTableWrap").innerHTML = `
      <div class="table-responsive">
        <table class="data-table">
          <thead>
            <tr>
              <th>Piece</th>
              <th>Category</th>
              <th>Unit Price</th>
              <th>Health</th>
              <th>Stock Quantity</th>
              <th>Active</th>
              <th>Save</th>
            </tr>
          </thead>
          <tbody>
            ${data.items
              .map((item) => {
                const health = item.stock <= 0 ? "Out of Stock" : item.stock <= 5 ? "Low Stock" : "In Stock";
                return `
                  <tr>
                    <td>
                      <div class="product-cell">
                        <img class="product-thumb" src="${esc(normalizeImgSrc(item.image))}" alt="${esc(item.name)}" />
                        <strong>${esc(item.name)}</strong>
                      </div>
                    </td>
                    <td>${esc(item.category)}</td>
                    <td class="num-col">${esc(formatINR(item.price))}</td>
                    <td><span class="status-badge ${statusBadgeClass(health)}">${esc(health)}</span></td>
                    <td>
                      <div class="inline-stock-editor">
                        <input type="number" min="0" step="1" class="stock-input" id="invStock-${esc(item.id)}" value="${esc(item.stock)}" />
                      </div>
                    </td>
                    <td>
                      <input type="checkbox" id="invActive-${esc(item.id)}" ${item.isActive ? "checked" : ""} />
                    </td>
                    <td>
                      <button type="button" class="btn btn-outline btn-sm" data-save-inv="${esc(item.id)}">Update</button>
                    </td>
                  </tr>
                `;
              })
              .join("")}
          </tbody>
        </table>
      </div>
    `;

    $("inventoryTableWrap").querySelectorAll("[data-save-inv]").forEach((btn) => {
      btn.onclick = async () => {
        const id = Number(btn.dataset.saveInv);
        const stock = Number($(`invStock-${id}`).value);
        const isActive = $(`invActive-${id}`).checked;
        btn.disabled = true;
        try {
          await api(`/inventory/${id}`, { method: "PATCH", body: JSON.stringify({ stock, isActive }) });
          showToast("Inventory updated");
          await Promise.all([loadInventory(), loadDashboard()]);
        } catch (err) {
          showToast(err.message, "error");
          btn.disabled = false;
        }
      };
    });
  }

  // ===== Orders Management =====
  async function loadOrders() {
    $("ordersTableWrap").innerHTML = '<div class="skeleton-block"></div>';
    const params = new URLSearchParams({
      q: $("orderSearchInput").value.trim(),
      status: $("orderStatusFilter").value,
      paymentMethod: $("orderPaymentFilter").value
    });
    const data = await api(`/orders?${params.toString()}`);
    state.orders = data.orders || [];
    state.orderPage = 1;
    renderOrders();
  }

  function renderOrders() {
    const total = state.orders.length;
    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (state.orderPage > totalPages) state.orderPage = totalPages;
    const start = (state.orderPage - 1) * PAGE_SIZE;
    const slice = state.orders.slice(start, start + PAGE_SIZE);

    if (!total) {
      $("ordersTableWrap").innerHTML = `
        <div class="empty-state">
          <i class="ri-shopping-bag-3-line"></i>
          <h4>No orders match your filters</h4>
          <p>Clear filters to inspect all orders.</p>
        </div>
      `;
      $("ordersPagination").innerHTML = "";
      return;
    }

    $("ordersTableWrap").innerHTML = `
      <div class="table-responsive">
        <table class="data-table">
          <thead>
            <tr>
              <th>Order ID</th>
              <th>Customer</th>
              <th>Date</th>
              <th>Items</th>
              <th>Payment</th>
              <th>Total</th>
              <th>Status</th>
              <th>Update Status</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody>
            ${slice
              .map(
                (o) => `
              <tr>
                <td class="num-col"><strong>#${esc(o.id)}</strong></td>
                <td>
                  <strong>${esc(o.customerName)}</strong>
                  <div class="small-meta">${esc(o.customerEmail)}</div>
                </td>
                <td>${esc(formatDate(o.createdAt))}</td>
                <td class="num-col">${esc(o.itemCount)}</td>
                <td>${esc(o.paymentMethod)}</td>
                <td class="num-col"><strong>${esc(formatINR(o.totalAmount))}</strong></td>
                <td><span class="status-badge ${statusBadgeClass(o.status)}">${esc(o.status)}</span></td>
                <td>
                  <select class="inline-select" data-order-status="${esc(o.id)}">
                    ${ORDER_STATUS_OPTIONS.map((st) => `<option value="${esc(st)}" ${st === o.status ? "selected" : ""}>${esc(st)}</option>`).join("")}
                  </select>
                </td>
                <td>
                  <button type="button" class="btn btn-outline btn-sm" data-open-order="${esc(o.id)}">
                    <i class="ri-eye-line"></i> View
                  </button>
                </td>
              </tr>
            `
              )
              .join("")}
          </tbody>
        </table>
      </div>
    `;

    $("ordersTableWrap").querySelectorAll("[data-order-status]").forEach((sel) => {
      sel.onchange = async () => {
        const id = Number(sel.dataset.orderStatus);
        const status = sel.value;
        try {
          await api(`/orders/${id}/status`, { method: "PATCH", body: JSON.stringify({ status }) });
          showToast(`Order #${id} updated to ${status}`);
          await Promise.all([loadOrders(), loadDashboard()]);
        } catch (err) {
          showToast(err.message, "error");
          await loadOrders();
        }
      };
    });

    $("ordersTableWrap").querySelectorAll("[data-open-order]").forEach((btn) => {
      btn.onclick = () => openOrderDetailModal(Number(btn.dataset.openOrder));
    });

    renderPagination("ordersPagination", state.orderPage, total, PAGE_SIZE, (page) => {
      state.orderPage = page;
      renderOrders();
    });
  }

  async function openOrderDetailModal(orderId) {
    const data = await api(`/orders/${orderId}`);
    const o = data.order;
    openModal(
      `Order #${o.id} — Details`,
      `
        <div class="detail-summary-grid">
          <div>
            <span class="eyebrow">Customer</span>
            <p style="margin:6px 0 2px"><strong>${esc(o.customerName)}</strong></p>
            <p style="margin:0;color:var(--muted)">${esc(o.customerEmail)}</p>
            <p style="margin:2px 0 0;color:var(--muted)">Phone: ${esc(o.phone || o.customerMobile || "Not provided")}</p>
          </div>
          <div>
            <span class="eyebrow">Fulfillment &amp; Payment</span>
            <p style="margin:6px 0 2px">Placed: ${esc(formatDate(o.createdAt))}</p>
            <p style="margin:0">Payment: <strong>${esc(o.paymentMethod)}</strong></p>
            <p style="margin:2px 0 0;color:var(--muted)">Address: ${esc(o.address)}</p>
          </div>
        </div>

        <div class="table-responsive">
          <table class="data-table">
            <thead>
              <tr>
                <th>Product</th>
                <th>Category</th>
                <th>Unit Price</th>
                <th>Qty</th>
                <th>Subtotal</th>
              </tr>
            </thead>
            <tbody>
              ${o.items
                .map(
                  (it) => `
                <tr>
                  <td>
                    <div class="product-cell">
                      <img class="product-thumb" src="${esc(normalizeImgSrc(it.image))}" alt="${esc(it.productName)}" />
                      <strong>${esc(it.productName)}</strong>
                    </div>
                  </td>
                  <td>${esc(it.category)}</td>
                  <td class="num-col">${esc(formatINR(it.price))}</td>
                  <td class="num-col">${esc(it.quantity)}</td>
                  <td class="num-col"><strong>${esc(formatINR(it.subtotal))}</strong></td>
                </tr>
              `
                )
                .join("")}
            </tbody>
          </table>
        </div>

        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;padding-top:6px;border-top:1px solid var(--border)">
          <div style="font-size:1.05rem">Order Total: <strong style="color:var(--gold-deep)">${esc(formatINR(o.totalAmount))}</strong></div>
          <div style="display:flex;gap:8px;align-items:center">
            <select id="modalOrderStatusSelect" class="select-input">
              ${ORDER_STATUS_OPTIONS.map((st) => `<option value="${esc(st)}" ${st === o.status ? "selected" : ""}>${esc(st)}</option>`).join("")}
            </select>
            <button type="button" id="modalSaveOrderStatusBtn" class="btn btn-primary btn-sm">Save Status</button>
          </div>
        </div>
      `
    );

    $("modalSaveOrderStatusBtn").onclick = async () => {
      const btn = $("modalSaveOrderStatusBtn");
      const status = $("modalOrderStatusSelect").value;
      btn.disabled = true;
      try {
        await api(`/orders/${o.id}/status`, { method: "PATCH", body: JSON.stringify({ status }) });
        showToast(`Order #${o.id} set to ${status}`);
        closeModal();
        await Promise.all([
          loadDashboard(),
          state.activeSection === "orders" ? loadOrders() : Promise.resolve()
        ]);
      } catch (err) {
        showToast(err.message, "error");
        btn.disabled = false;
      }
    };
  }

  // ===== Customer Management =====
  async function loadCustomers() {
    $("customersTableWrap").innerHTML = '<div class="skeleton-block"></div>';
    const params = new URLSearchParams({
      q: $("customerSearchInput").value.trim(),
      status: $("customerStatusFilter").value
    });
    const data = await api(`/customers?${params.toString()}`);
    state.customers = data.customers || [];
    state.customerPage = 1;
    renderCustomers();
  }

  function renderCustomers() {
    const total = state.customers.length;
    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (state.customerPage > totalPages) state.customerPage = totalPages;
    const start = (state.customerPage - 1) * PAGE_SIZE;
    const slice = state.customers.slice(start, start + PAGE_SIZE);

    if (!total) {
      $("customersTableWrap").innerHTML = `
        <div class="empty-state">
          <i class="ri-group-line"></i>
          <h4>No matching customers</h4>
        </div>
      `;
      $("customersPagination").innerHTML = "";
      return;
    }

    $("customersTableWrap").innerHTML = `
      <div class="table-responsive">
        <table class="data-table">
          <thead>
            <tr>
              <th>Customer</th>
              <th>Mobile</th>
              <th>Joined</th>
              <th>Orders</th>
              <th>Total Spent</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${slice
              .map(
                (c) => `
              <tr>
                <td>
                  <strong>${esc(c.fullName)}</strong>
                  <div class="small-meta">${esc(c.email)}</div>
                </td>
                <td class="num-col">${esc(c.mobile || "Not provided")}</td>
                <td>${esc(formatDate(c.createdAt, false))}</td>
                <td class="num-col">${esc(c.orderCount)}</td>
                <td class="num-col"><strong>${esc(formatINR(c.totalSpent))}</strong></td>
                <td><span class="status-badge ${statusBadgeClass(c.accountStatus)}">${esc(c.accountStatus)}</span></td>
                <td>
                  <div class="row-actions">
                    <button type="button" class="btn btn-outline btn-sm" data-view-customer="${esc(c.id)}">
                      <i class="ri-user-search-line"></i> Manage
                    </button>
                  </div>
                </td>
              </tr>
            `
              )
              .join("")}
          </tbody>
        </table>
      </div>
    `;

    $("customersTableWrap").querySelectorAll("[data-view-customer]").forEach((btn) => {
      btn.onclick = () => openCustomerModal(Number(btn.dataset.viewCustomer));
    });

    renderPagination("customersPagination", state.customerPage, total, PAGE_SIZE, (page) => {
      state.customerPage = page;
      renderCustomers();
    });
  }

  async function openCustomerModal(customerId) {
    const data = await api(`/customers/${customerId}`);
    const c = data.customer;
    const orders = data.orders || [];

    openModal(
      `Customer Account — ${c.fullName}`,
      `
        <form id="customerEditForm" class="stack-form">
          <div class="form-grid-2">
            <div class="field-group">
              <label for="custFullName">Full Name</label>
              <input type="text" id="custFullName" value="${esc(c.fullName)}" required />
            </div>
            <div class="field-group">
              <label for="custEmail">Email Address</label>
              <input type="email" id="custEmail" value="${esc(c.email)}" required />
            </div>
          </div>
          <div class="form-grid-2">
            <div class="field-group">
              <label for="custMobile">Mobile Number</label>
              <input type="text" id="custMobile" value="${esc(c.mobile || "")}" placeholder="10-15 digits" />
            </div>
            <div class="field-group">
              <label for="custAccountStatus">Account Status</label>
              <select id="custAccountStatus">
                <option value="Active" ${c.accountStatus === "Active" ? "selected" : ""}>Active</option>
                <option value="Suspended" ${c.accountStatus === "Suspended" ? "selected" : ""}>Suspended</option>
              </select>
            </div>
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px">
            <span class="small-meta">Joined ${esc(formatDate(c.createdAt))} · Active Cart Items: ${esc(c.cartCount)}</span>
            <button type="submit" id="custSaveBtn" class="btn btn-primary btn-sm">Save Customer</button>
          </div>
        </form>

        <div style="border-top:1px solid var(--border);padding-top:16px">
          <h4 style="margin:0 0 10px;font-family:'Playfair Display',serif">Order History (${esc(orders.length)})</h4>
          ${
            orders.length
              ? `
            <div class="table-responsive">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>Order</th>
                    <th>Date</th>
                    <th>Items</th>
                    <th>Payment</th>
                    <th>Total</th>
                    <th>Status</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  ${orders
                    .map(
                      (o) => `
                    <tr>
                      <td class="num-col">#${esc(o.id)}</td>
                      <td>${esc(formatDate(o.createdAt, false))}</td>
                      <td class="num-col">${esc(o.itemCount)}</td>
                      <td>${esc(o.paymentMethod)}</td>
                      <td class="num-col"><strong>${esc(formatINR(o.totalAmount))}</strong></td>
                      <td><span class="status-badge ${statusBadgeClass(o.status)}">${esc(o.status)}</span></td>
                      <td><button type="button" class="btn btn-ghost btn-sm" data-cust-order="${esc(o.id)}">Details</button></td>
                    </tr>
                  `
                    )
                    .join("")}
                </tbody>
              </table>
            </div>
          `
              : '<p class="muted-text">No orders placed by this customer yet.</p>'
          }
        </div>
      `
    );

    $("customerEditForm").onsubmit = async (e) => {
      e.preventDefault();
      const btn = $("custSaveBtn");
      btn.disabled = true;
      try {
        await api(`/customers/${c.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            fullName: $("custFullName").value.trim(),
            email: $("custEmail").value.trim(),
            mobile: $("custMobile").value.trim(),
            accountStatus: $("custAccountStatus").value
          })
        });
        showToast("Customer account updated");
        closeModal();
        await Promise.all([loadCustomers(), loadDashboard()]);
      } catch (err) {
        showToast(err.message, "error");
        btn.disabled = false;
      }
    };

    $("modalBody").querySelectorAll("[data-cust-order]").forEach((btn) => {
      btn.onclick = () => openOrderDetailModal(Number(btn.dataset.custOrder));
    });
  }

  // ===== Contact Messages =====
  async function loadMessages() {
    const params = new URLSearchParams({
      q: $("messageSearchInput").value.trim(),
      status: $("messageStatusFilter").value
    });
    const data = await api(`/messages?${params.toString()}`);
    state.messages = data.messages || [];

    if (!state.messages.length) {
      $("messagesWrap").innerHTML = `
        <div class="empty-state">
          <i class="ri-chat-3-line"></i>
          <h4>No contact messages yet</h4>
          <p>Customer inquiries sent via the contact endpoint will appear here for follow-up.</p>
        </div>
      `;
      return;
    }

    $("messagesWrap").innerHTML = `
      <div class="table-responsive">
        <table class="data-table">
          <thead>
            <tr>
              <th>Sender</th>
              <th>Subject</th>
              <th>Date</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${state.messages
              .map(
                (msg) => `
              <tr>
                <td>
                  <strong>${esc(msg.name)}</strong>
                  <div class="small-meta">${esc(msg.email)}${msg.phone ? ` · ${esc(msg.phone)}` : ""}</div>
                </td>
                <td>${esc(msg.subject)}</td>
                <td>${esc(formatDate(msg.createdAt))}</td>
                <td><span class="status-badge ${statusBadgeClass(msg.status)}">${esc(msg.status)}</span></td>
                <td>
                  <div class="row-actions">
                    <button type="button" class="btn btn-outline btn-sm" data-open-msg="${esc(msg.id)}">Open</button>
                    <button type="button" class="btn btn-danger-outline btn-sm" data-del-msg="${esc(msg.id)}"><i class="ri-delete-bin-line"></i></button>
                  </div>
                </td>
              </tr>
            `
              )
              .join("")}
          </tbody>
        </table>
      </div>
    `;

    $("messagesWrap").querySelectorAll("[data-open-msg]").forEach((btn) => {
      const msg = state.messages.find((m) => m.id === Number(btn.dataset.openMsg));
      btn.onclick = () => openMessageModal(msg);
    });

    $("messagesWrap").querySelectorAll("[data-del-msg]").forEach((btn) => {
      const id = Number(btn.dataset.delMsg);
      btn.onclick = () =>
        openConfirmModal({
          title: "Delete contact message?",
          message: "This inquiry will be permanently removed.",
          confirmLabel: "Delete Message",
          danger: true,
          onConfirm: async () => {
            await api(`/messages/${id}`, { method: "DELETE" });
            showToast("Message deleted");
            await Promise.all([loadMessages(), loadDashboard()]);
          }
        });
    });
  }

  function openMessageModal(msg) {
    openModal(
      `Inquiry — ${msg.subject}`,
      `
        <div class="detail-summary-grid">
          <div>
            <span class="eyebrow">From</span>
            <p style="margin:6px 0 2px"><strong>${esc(msg.name)}</strong></p>
            <p style="margin:0;color:var(--muted)">${esc(msg.email)}</p>
          </div>
          <div>
            <span class="eyebrow">Received</span>
            <p style="margin:6px 0 2px">${esc(formatDate(msg.createdAt))}</p>
            <p style="margin:0;color:var(--muted)">Phone: ${esc(msg.phone || "Not provided")}</p>
          </div>
        </div>
        <div style="background:#fff;border:1px solid var(--border);border-radius:12px;padding:14px;line-height:1.6">
          ${esc(msg.message)}
        </div>
        <form id="msgUpdateForm" class="stack-form">
          <div class="field-group">
            <label for="msgStatusSelect">Inquiry Status</label>
            <select id="msgStatusSelect">
              ${["Unread", "Read", "Replied"].map((s) => `<option value="${s}" ${s === msg.status ? "selected" : ""}>${s}</option>`).join("")}
            </select>
          </div>
          <div class="field-group">
            <label for="msgNotesInput">Internal Admin Notes</label>
            <textarea id="msgNotesInput" rows="3" placeholder="Record reply or follow-up details...">${esc(msg.adminNotes || "")}</textarea>
          </div>
          <div class="modal-actions">
            <button type="button" id="msgCancelBtn" class="btn btn-outline">Close</button>
            <button type="submit" id="msgSaveBtn" class="btn btn-primary">Save Update</button>
          </div>
        </form>
      `,
      580
    );

    $("msgCancelBtn").onclick = closeModal;
    $("msgUpdateForm").onsubmit = async (e) => {
      e.preventDefault();
      const btn = $("msgSaveBtn");
      btn.disabled = true;
      try {
        await api(`/messages/${msg.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            status: $("msgStatusSelect").value,
            adminNotes: $("msgNotesInput").value.trim()
          })
        });
        showToast("Inquiry updated");
        closeModal();
        await Promise.all([loadMessages(), loadDashboard()]);
      } catch (err) {
        showToast(err.message, "error");
        btn.disabled = false;
      }
    };
  }

  // ===== Newsletter Subscribers =====
  async function loadSubscribers() {
    const q = $("subscriberSearchInput").value.trim();
    const data = await api(`/subscribers${q ? `?q=${encodeURIComponent(q)}` : ""}`);
    state.subscribers = data.subscribers || [];

    if (!state.subscribers.length) {
      $("subscribersWrap").innerHTML = `
        <div class="empty-state">
          <i class="ri-mail-send-line"></i>
          <h4>No subscribers found</h4>
        </div>
      `;
      return;
    }

    $("subscribersWrap").innerHTML = `
      <div class="table-responsive">
        <table class="data-table">
          <thead>
            <tr>
              <th>ID</th>
              <th>Email Address</th>
              <th>Subscribed Date</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${state.subscribers
              .map(
                (s) => `
              <tr>
                <td class="num-col">#${esc(s.id)}</td>
                <td><strong>${esc(s.email)}</strong></td>
                <td>${esc(formatDate(s.subscribedAt))}</td>
                <td>
                  <button type="button" class="btn btn-danger-outline btn-sm" data-del-sub="${esc(s.id)}">
                    <i class="ri-delete-bin-line"></i> Remove
                  </button>
                </td>
              </tr>
            `
              )
              .join("")}
          </tbody>
        </table>
      </div>
    `;

    $("subscribersWrap").querySelectorAll("[data-del-sub]").forEach((btn) => {
      const sub = state.subscribers.find((s) => s.id === Number(btn.dataset.delSub));
      btn.onclick = () =>
        openConfirmModal({
          title: "Remove subscriber?",
          message: `Remove ${sub.email} from the newsletter list?`,
          confirmLabel: "Remove",
          danger: true,
          onConfirm: async () => {
            await api(`/subscribers/${sub.id}`, { method: "DELETE" });
            showToast("Subscriber removed");
            await Promise.all([loadSubscribers(), loadDashboard()]);
          }
        });
    });
  }

  function openAddSubscriberModal() {
    openModal(
      "Add Newsletter Subscriber",
      `
        <form id="addSubscriberForm" class="stack-form">
          <div class="field-group">
            <label for="newSubscriberEmail">Email Address</label>
            <input type="email" id="newSubscriberEmail" placeholder="client@example.com" required />
          </div>
          <div class="modal-actions">
            <button type="button" id="subCancelBtn" class="btn btn-outline">Cancel</button>
            <button type="submit" id="subSaveBtn" class="btn btn-primary">Add Subscriber</button>
          </div>
        </form>
      `,
      440
    );
    $("subCancelBtn").onclick = closeModal;
    $("addSubscriberForm").onsubmit = async (e) => {
      e.preventDefault();
      const btn = $("subSaveBtn");
      btn.disabled = true;
      try {
        await api("/subscribers", {
          method: "POST",
          body: JSON.stringify({ email: $("newSubscriberEmail").value.trim() })
        });
        showToast("Subscriber added");
        closeModal();
        await Promise.all([loadSubscribers(), loadDashboard()]);
      } catch (err) {
        showToast(err.message, "error");
        btn.disabled = false;
      }
    };
  }

  function exportSubscribersCsv() {
    if (!state.subscribers.length) {
      showToast("No subscribers to export", "error");
      return;
    }
    const rows = [
      ["id", "email", "subscribed_at"],
      ...state.subscribers.map((s) => [s.id, s.email, s.subscribedAt])
    ];
    const csv = rows.map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "luxuryjewels-subscribers.csv";
    a.click();
    URL.revokeObjectURL(url);
  }

  // ===== Pagination Helper =====
  function renderPagination(containerId, currentPage, totalItems, pageSize, onPageChange) {
    const el = $(containerId);
    const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
    if (totalItems <= pageSize) {
      el.innerHTML = `<span>Showing ${totalItems} item(s)</span>`;
      return;
    }
    const from = (currentPage - 1) * pageSize + 1;
    const to = Math.min(totalItems, currentPage * pageSize);
    el.innerHTML = `
      <span>Showing ${from}–${to} of ${totalItems}</span>
      <div class="pagination-controls">
        <button type="button" class="btn btn-outline btn-sm" id="${containerId}-prev" ${currentPage <= 1 ? "disabled" : ""}>Previous</button>
        <button type="button" class="btn btn-outline btn-sm" disabled>Page ${currentPage} / ${totalPages}</button>
        <button type="button" class="btn btn-outline btn-sm" id="${containerId}-next" ${currentPage >= totalPages ? "disabled" : ""}>Next</button>
      </div>
    `;
    $(`${containerId}-prev`).onclick = () => onPageChange(currentPage - 1);
    $(`${containerId}-next`).onclick = () => onPageChange(currentPage + 1);
  }

  // ===== Wire Up Events =====
  function bindEvents() {
    $("toggleLoginPwd").onclick = () => {
      const input = $("adminLoginPassword");
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      $("toggleLoginPwd").innerHTML = `<i class="${show ? "ri-eye-off-line" : "ri-eye-line"}"></i>`;
    };

    $("adminLoginForm").onsubmit = async (e) => {
      e.preventDefault();
      $("authErrorBox").hidden = true;
      const btn = $("adminLoginBtn");
      btn.disabled = true;
      try {
        const data = await api("/auth/login", {
          method: "POST",
          body: JSON.stringify({
            email: $("adminLoginEmail").value.trim(),
            password: $("adminLoginPassword").value
          })
        });
        showToast("Signed in to LuxuryJewels Admin Studio");
        await showAppShell(data.admin);
      } catch (err) {
        $("authErrorBox").textContent = err.message;
        $("authErrorBox").hidden = false;
      } finally {
        btn.disabled = false;
      }
    };

    document.querySelectorAll(".nav-item[data-section]").forEach((btn) => {
      btn.onclick = () => switchSection(btn.dataset.section);
    });

    document.querySelectorAll("[data-jump-section]").forEach((btn) => {
      btn.onclick = () => {
        $("profileDropdown").hidden = true;
        switchSection(btn.dataset.jumpSection);
      };
    });

    $("openSidebarBtn").onclick = () => {
      $("sidebar").classList.add("open");
      $("sidebarBackdrop").classList.add("show");
    };
    $("closeSidebarBtn").onclick = closeMobileSidebar;
    $("sidebarBackdrop").onclick = closeMobileSidebar;

    $("notifBellBtn").onclick = (e) => {
      e.stopPropagation();
      $("profileDropdown").hidden = true;
      $("notifDropdown").hidden = !$("notifDropdown").hidden;
    };

    $("profileMenuBtn").onclick = (e) => {
      e.stopPropagation();
      $("notifDropdown").hidden = true;
      $("profileDropdown").hidden = !$("profileDropdown").hidden;
    };

    document.addEventListener("click", (e) => {
      if (!e.target.closest(".dropdown-wrap")) {
        $("notifDropdown").hidden = true;
        $("profileDropdown").hidden = true;
      }
    });

    $("sidebarLogoutBtn").onclick = handleLogout;
    $("topLogoutBtn").onclick = handleLogout;
    $("modalCloseBtn").onclick = closeModal;
    $("modalBackdrop").onclick = (e) => {
      if (e.target === $("modalBackdrop")) closeModal();
    };

    // Quick search from top bar
    $("globalQuickSearch").onkeydown = async (e) => {
      if (e.key !== "Enter") return;
      const term = $("globalQuickSearch").value.trim();
      if (!term) return;
      if (/^#?\d+$/.test(term)) {
        $("orderSearchInput").value = term.replace(/^#/, "");
        await switchSection("orders");
      } else {
        $("productSearchInput").value = term;
        await switchSection("products");
      }
    };

    // Products controls
    $("dashAddProductBtn").onclick = async () => {
      await switchSection("products");
      openProductModal();
    };
    $("addProductBtn").onclick = () => openProductModal();
    $("productsTableModeBtn").onclick = () => {
      state.productViewMode = "table";
      $("productsTableModeBtn").classList.add("active");
      $("productsGridModeBtn").classList.remove("active");
      renderProducts();
    };
    $("productsGridModeBtn").onclick = () => {
      state.productViewMode = "grid";
      $("productsGridModeBtn").classList.add("active");
      $("productsTableModeBtn").classList.remove("active");
      renderProducts();
    };
    $("productSearchInput").oninput = debounce(loadProducts);
    $("productCategoryFilter").onchange = loadProducts;
    $("productStockFilter").onchange = loadProducts;
    $("productSortSelect").onchange = loadProducts;

    // Categories
    $("addCategoryBtn").onclick = () => openCategoryModal();

    // Inventory
    $("inventorySearchInput").oninput = debounce(loadInventory);
    $("inventoryFilterSelect").onchange = loadInventory;
    $("refreshInventoryBtn").onclick = loadInventory;

    // Orders
    $("orderSearchInput").oninput = debounce(loadOrders);
    $("orderStatusFilter").onchange = loadOrders;
    $("orderPaymentFilter").onchange = loadOrders;
    $("refreshOrdersBtn").onclick = loadOrders;

    // Customers
    $("customerSearchInput").oninput = debounce(loadCustomers);
    $("customerStatusFilter").onchange = loadCustomers;
    $("refreshCustomersBtn").onclick = loadCustomers;

    // Messages
    $("messageSearchInput").oninput = debounce(loadMessages);
    $("messageStatusFilter").onchange = loadMessages;
    $("refreshMessagesBtn").onclick = loadMessages;

    // Subscribers
    $("subscriberSearchInput").oninput = debounce(loadSubscribers);
    $("addSubscriberBtn").onclick = openAddSubscriberModal;
    $("exportSubscribersBtn").onclick = exportSubscribersCsv;

    // Admin Profile Forms
    $("adminProfileInfoForm").onsubmit = async (e) => {
      e.preventDefault();
      try {
        const data = await api("/profile", {
          method: "PUT",
          body: JSON.stringify({
            fullName: $("adminProfileName").value.trim(),
            email: $("adminProfileEmail").value.trim()
          })
        });
        state.admin = data.admin;
        updateAdminChrome();
        showToast("Profile updated");
      } catch (err) {
        showToast(err.message, "error");
      }
    };

    $("adminPasswordForm").onsubmit = async (e) => {
      e.preventDefault();
      const nextPwd = $("adminNewPassword").value;
      const confirmPwd = $("adminConfirmPassword").value;
      if (nextPwd !== confirmPwd) {
        showToast("New password and confirmation do not match", "error");
        return;
      }
      try {
        await api("/profile", {
          method: "PUT",
          body: JSON.stringify({
            fullName: $("adminProfileName").value.trim(),
            email: $("adminProfileEmail").value.trim(),
            currentPassword: $("adminCurrentPassword").value,
            newPassword: nextPwd
          })
        });
        $("adminCurrentPassword").value = "";
        $("adminNewPassword").value = "";
        $("adminConfirmPassword").value = "";
        showToast("Password changed successfully");
      } catch (err) {
        showToast(err.message, "error");
      }
    };
  }

  bindEvents();
  checkSession();
})();
