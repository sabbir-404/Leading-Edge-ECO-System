"use strict";

// electron/preload.ts
var import_electron = require("electron");
var appActivityListeners = /* @__PURE__ */ new Set();
var pendingInvokes = /* @__PURE__ */ new Map();
var nextInvokeId = 0;
var describeActivity = (channel) => {
  if (/upload|attach|file/i.test(channel)) return "Uploading or saving files\u2026";
  if (/^(get|load|list|search|fetch|check|make-get|make-search|make-load)/i.test(channel)) return "Loading data\u2026";
  if (/^(create|save|update|delete|approve|alter|make-create|make-save|make-update|make-delete|make-approve)/i.test(channel)) return "Saving changes\u2026";
  return "Working in the background\u2026";
};
var publishAppActivity = () => {
  const pending = [...pendingInvokes.values()];
  const activity = {
    pendingCount: pending.length,
    label: pending.length ? describeActivity(pending[pending.length - 1].channel) : "",
    startedAt: pending.length ? Math.min(...pending.map((item) => item.startedAt)) : null
  };
  for (const listener of appActivityListeners) {
    try {
      listener(activity);
    } catch {
    }
  }
};
var invokeIpc = import_electron.ipcRenderer.invoke.bind(import_electron.ipcRenderer);
import_electron.ipcRenderer.invoke = (channel, ...args) => {
  const id = ++nextInvokeId;
  pendingInvokes.set(id, { channel: String(channel), startedAt: Date.now() });
  publishAppActivity();
  return invokeIpc(channel, ...args).finally(() => {
    pendingInvokes.delete(id);
    publishAppActivity();
  });
};
import_electron.contextBridge.exposeInMainWorld("electron", {
  onAppActivity: (callback) => {
    appActivityListeners.add(callback);
    const current = [...pendingInvokes.values()];
    callback({
      pendingCount: current.length,
      label: current.length ? describeActivity(current[current.length - 1].channel) : "",
      startedAt: current.length ? Math.min(...current.map((item) => item.startedAt)) : null
    });
    return () => appActivityListeners.delete(callback);
  },
  // Groups
  getGroups: () => import_electron.ipcRenderer.invoke("get-groups"),
  createGroup: (group) => import_electron.ipcRenderer.invoke("create-group", group),
  updateGroup: (id, group) => import_electron.ipcRenderer.invoke("update-group", id, group),
  deleteGroup: (id) => import_electron.ipcRenderer.invoke("delete-group", id),
  // Ledgers
  getLedgers: () => import_electron.ipcRenderer.invoke("get-ledgers"),
  createLedger: (ledger) => import_electron.ipcRenderer.invoke("create-ledger", ledger),
  deleteLedger: (id) => import_electron.ipcRenderer.invoke("delete-ledger", id),
  // Vouchers
  getVouchers: () => import_electron.ipcRenderer.invoke("get-vouchers"),
  createVoucher: (voucher) => import_electron.ipcRenderer.invoke("create-voucher", voucher),
  deleteVoucher: (id) => import_electron.ipcRenderer.invoke("delete-voucher", id),
  // Voucher Types
  getVoucherTypes: () => import_electron.ipcRenderer.invoke("get-voucher-types"),
  createVoucherType: (payload) => import_electron.ipcRenderer.invoke("create-voucher-type", payload),
  updateVoucherType: (id, payload) => import_electron.ipcRenderer.invoke("update-voucher-type", id, payload),
  deleteVoucherType: (id) => import_electron.ipcRenderer.invoke("delete-voucher-type", id),
  // Units
  getUnits: () => import_electron.ipcRenderer.invoke("get-units"),
  createUnit: (unit) => import_electron.ipcRenderer.invoke("create-unit", unit),
  deleteUnit: (id) => import_electron.ipcRenderer.invoke("delete-unit", id),
  // Stock Groups
  getStockGroups: () => import_electron.ipcRenderer.invoke("get-stock-groups"),
  createStockGroup: (group) => import_electron.ipcRenderer.invoke("create-stock-group", group),
  updateStockGroup: (id, group) => import_electron.ipcRenderer.invoke("update-stock-group", id, group),
  deleteStockGroup: (id) => import_electron.ipcRenderer.invoke("delete-stock-group", id),
  // Stock Items
  getStockItems: () => import_electron.ipcRenderer.invoke("get-stock-items"),
  createStockItem: (item) => import_electron.ipcRenderer.invoke("create-stock-item", item),
  deleteStockItem: (id) => import_electron.ipcRenderer.invoke("delete-stock-item", id),
  // Products
  getProducts: (opts) => import_electron.ipcRenderer.invoke("get-products", opts),
  getProduct: (id) => import_electron.ipcRenderer.invoke("get-product", id),
  getProductLedgerDetail: (id) => import_electron.ipcRenderer.invoke("get-product-ledger-detail", id),
  getProductRequisitionSummary: (productId, filters) => import_electron.ipcRenderer.invoke("get-product-requisition-summary", productId, filters),
  getProductPriceHistory: () => import_electron.ipcRenderer.invoke("get-product-price-history"),
  createProduct: (product) => import_electron.ipcRenderer.invoke("create-product", product),
  updateProduct: (product) => import_electron.ipcRenderer.invoke("update-product", product),
  deleteProduct: (id, performedByName, userRole) => import_electron.ipcRenderer.invoke("delete-product", id, performedByName, userRole),
  requestProductDeletion: (id, performedByName, notes) => import_electron.ipcRenderer.invoke("request-product-deletion", id, performedByName, notes),
  approveProductDeletion: (id, performedByName) => import_electron.ipcRenderer.invoke("approve-product-deletion", id, performedByName),
  rejectProductDeletion: (id) => import_electron.ipcRenderer.invoke("reject-product-deletion", id),
  restoreProduct: (id) => import_electron.ipcRenderer.invoke("restore-product", id),
  getProductModelRules: () => import_electron.ipcRenderer.invoke("get-product-model-rules"),
  saveProductModelRule: (rule) => import_electron.ipcRenderer.invoke("save-product-model-rule", rule),
  deleteProductModelRule: (id) => import_electron.ipcRenderer.invoke("delete-product-model-rule", id),
  getProductOrigins: () => import_electron.ipcRenderer.invoke("get-product-origins"),
  saveProductOrigin: (origin) => import_electron.ipcRenderer.invoke("save-product-origin", origin),
  deleteProductOrigin: (id) => import_electron.ipcRenderer.invoke("delete-product-origin", id),
  getProductAttributes: () => import_electron.ipcRenderer.invoke("get-product-attributes"),
  saveProductAttribute: (attribute) => import_electron.ipcRenderer.invoke("save-product-attribute", attribute),
  deleteProductAttribute: (id) => import_electron.ipcRenderer.invoke("delete-product-attribute", id),
  getDamagedGoods: () => import_electron.ipcRenderer.invoke("get-damaged-goods"),
  createDamagedGoods: (payload) => import_electron.ipcRenderer.invoke("create-damaged-goods", payload),
  updateDamagedGoodsStatus: (id, status, payload) => import_electron.ipcRenderer.invoke("update-damaged-goods-status", id, status, payload),
  // Godowns / Warehouses
  getGodowns: () => import_electron.ipcRenderer.invoke("get-godowns"),
  createGodown: (godown) => import_electron.ipcRenderer.invoke("create-godown", godown),
  updateGodown: (godown) => import_electron.ipcRenderer.invoke("update-godown", godown),
  deleteGodown: (id) => import_electron.ipcRenderer.invoke("delete-godown", id),
  // Purchase Bills
  getPurchaseBills: () => import_electron.ipcRenderer.invoke("get-purchase-bills"),
  createPurchaseBill: (bill) => import_electron.ipcRenderer.invoke("create-purchase-bill", bill),
  deletePurchaseBill: (id) => import_electron.ipcRenderer.invoke("delete-purchase-bill", id),
  // Users
  getUsers: (opts) => import_electron.ipcRenderer.invoke("get-users", opts),
  createUser: (user) => import_electron.ipcRenderer.invoke("create-user", user),
  updateUser: (user) => import_electron.ipcRenderer.invoke("update-user", user),
  deleteUser: (id) => import_electron.ipcRenderer.invoke("delete-user", id),
  authenticateUser: (creds) => import_electron.ipcRenderer.invoke("authenticate-user", creds),
  clearSession: () => import_electron.ipcRenderer.invoke("clear-session"),
  getActiveSessions: () => import_electron.ipcRenderer.invoke("get-active-sessions"),
  kickUserSession: (userId) => import_electron.ipcRenderer.invoke("kick-user-session", userId),
  verifyAdminPassword: (data) => import_electron.ipcRenderer.invoke("verify-admin-password", data),
  // User Groups
  getUserGroups: (opts) => import_electron.ipcRenderer.invoke("get-user-groups", opts),
  createUserGroup: (group) => import_electron.ipcRenderer.invoke("create-user-group", group),
  updateUserGroup: (group) => import_electron.ipcRenderer.invoke("update-user-group", group),
  deleteUserGroup: (id) => import_electron.ipcRenderer.invoke("delete-user-group", id),
  // Permission Levels
  getPermissionLevels: () => import_electron.ipcRenderer.invoke("get-permission-levels"),
  createPermissionLevel: (payload) => import_electron.ipcRenderer.invoke("create-permission-level", payload),
  updatePermissionLevel: (payload) => import_electron.ipcRenderer.invoke("update-permission-level", payload),
  deletePermissionLevel: (id) => import_electron.ipcRenderer.invoke("delete-permission-level", id),
  // Notifications
  getNotifications: (userId) => import_electron.ipcRenderer.invoke("get-notifications", userId),
  sendNotification: (notification) => import_electron.ipcRenderer.invoke("send-notification", notification),
  markNotificationRead: (id) => import_electron.ipcRenderer.invoke("mark-notification-read", id),
  markAllNotificationsRead: (userId) => import_electron.ipcRenderer.invoke("mark-all-notifications-read", userId),
  deleteNotification: (id) => import_electron.ipcRenderer.invoke("delete-notification", id),
  clearAllNotifications: (userId) => import_electron.ipcRenderer.invoke("clear-all-notifications", userId),
  // Image Picker
  pickImage: () => import_electron.ipcRenderer.invoke("pick-image"),
  // Companies
  getCompanies: () => import_electron.ipcRenderer.invoke("get-companies"),
  createCompany: (company) => import_electron.ipcRenderer.invoke("create-company", company),
  // Dashboard
  getDashboardStats: () => import_electron.ipcRenderer.invoke("get-dashboard-stats"),
  // Settings
  getSettings: () => import_electron.ipcRenderer.invoke("get-settings"),
  updateSettings: (settings) => import_electron.ipcRenderer.invoke("update-settings", settings),
  // Website (MySQL)
  websiteGetProducts: () => import_electron.ipcRenderer.invoke("website-get-products"),
  websiteGetOrders: () => import_electron.ipcRenderer.invoke("website-get-orders"),
  websiteUpdateOrder: (order) => import_electron.ipcRenderer.invoke("website-update-order", order),
  websiteGetCategories: () => import_electron.ipcRenderer.invoke("website-get-categories"),
  websiteGetStats: () => import_electron.ipcRenderer.invoke("website-get-stats"),
  // Legacy, can keep or remove if unused
  websiteGetDashboardData: () => import_electron.ipcRenderer.invoke("website-get-dashboard-data"),
  // Website Products
  websiteCreateProduct: (product) => import_electron.ipcRenderer.invoke("website-create-product", product),
  websiteUpdateProduct: (product) => import_electron.ipcRenderer.invoke("website-update-product", product),
  websiteDeleteProduct: (id) => import_electron.ipcRenderer.invoke("website-delete-product", id),
  websiteDeleteProductsBulk: (ids) => import_electron.ipcRenderer.invoke("website-delete-products-bulk", ids),
  websiteUpdateProductStatusBulk: (ids, isVisible) => import_electron.ipcRenderer.invoke("website-update-product-status-bulk", { ids, isVisible }),
  // Website Orders
  websiteCreateOrder: (order) => import_electron.ipcRenderer.invoke("website-create-order", order),
  // Website Users
  websiteGetUsers: () => import_electron.ipcRenderer.invoke("website-get-users"),
  // Reports
  reportTrialBalance: () => import_electron.ipcRenderer.invoke("report-trial-balance"),
  reportBalanceSheet: () => import_electron.ipcRenderer.invoke("report-balance-sheet"),
  reportProfitAndLoss: () => import_electron.ipcRenderer.invoke("report-profit-and-loss"),
  reportStockSummary: () => import_electron.ipcRenderer.invoke("report-stock-summary"),
  reportDayBook: (params) => import_electron.ipcRenderer.invoke("report-day-book", params),
  // Billing / POS
  searchBillingCustomers: (query) => import_electron.ipcRenderer.invoke("search-billing-customers", query),
  createBillingCustomer: (customer) => import_electron.ipcRenderer.invoke("create-billing-customer", customer),
  deleteBillingCustomer: (id) => import_electron.ipcRenderer.invoke("delete-billing-customer", id),
  createBill: (bill) => import_electron.ipcRenderer.invoke("create-bill", bill),
  getBills: (opts) => import_electron.ipcRenderer.invoke("get-bills", opts),
  getBillDetails: (id) => import_electron.ipcRenderer.invoke("get-bill-details", id),
  updateBill: (bill) => import_electron.ipcRenderer.invoke("update-bill", bill),
  getBillAudit: (billId) => import_electron.ipcRenderer.invoke("get-bill-audit", billId),
  changePassword: (data) => import_electron.ipcRenderer.invoke("change-password", data),
  // --- PHASE 2: Website Expansion ---
  // Categories
  websiteCreateCategory: (cat) => import_electron.ipcRenderer.invoke("website-create-category", cat),
  websiteUpdateCategory: (cat) => import_electron.ipcRenderer.invoke("website-update-category", cat),
  websiteDeleteCategory: (id) => import_electron.ipcRenderer.invoke("website-delete-category", id),
  // Projects
  websiteGetProjects: () => import_electron.ipcRenderer.invoke("website-get-projects"),
  websiteCreateProject: (p) => import_electron.ipcRenderer.invoke("website-create-project", p),
  websiteUpdateProject: (p) => import_electron.ipcRenderer.invoke("website-update-project", p),
  websiteDeleteProject: (id) => import_electron.ipcRenderer.invoke("website-delete-project", id),
  // Pages
  websiteGetPages: () => import_electron.ipcRenderer.invoke("website-get-pages"),
  websiteCreatePage: (p) => import_electron.ipcRenderer.invoke("website-create-page", p),
  websiteUpdatePage: (p) => import_electron.ipcRenderer.invoke("website-update-page", p),
  websiteDeletePage: (id) => import_electron.ipcRenderer.invoke("website-delete-page", id),
  // Media
  websiteGetMedia: () => import_electron.ipcRenderer.invoke("website-get-media"),
  // Shipping
  websiteGetShippingAreas: () => import_electron.ipcRenderer.invoke("website-get-shipping-areas"),
  websiteCreateShippingArea: (a) => import_electron.ipcRenderer.invoke("website-create-shipping-area", a),
  websiteDeleteShippingArea: (id) => import_electron.ipcRenderer.invoke("website-delete-shipping-area", id),
  websiteGetShippingMethods: () => import_electron.ipcRenderer.invoke("website-get-shipping-methods"),
  websiteCreateShippingMethod: (m) => import_electron.ipcRenderer.invoke("website-create-shipping-method", m),
  websiteUpdateShippingMethod: (m) => import_electron.ipcRenderer.invoke("website-update-shipping-method", m),
  websiteDeleteShippingMethod: (id) => import_electron.ipcRenderer.invoke("website-delete-shipping-method", id),
  // Newsletter
  websiteGetNewsletters: () => import_electron.ipcRenderer.invoke("website-get-newsletters"),
  // Config
  websiteGetConfig: () => import_electron.ipcRenderer.invoke("website-get-config"),
  websiteUpdateConfig: (config) => import_electron.ipcRenderer.invoke("website-update-config", config),
  saveSupabaseConfig: (config) => import_electron.ipcRenderer.invoke("save-supabase-config", config),
  getDeviceId: () => import_electron.ipcRenderer.invoke("get-device-id"),
  activateLicense: (key) => import_electron.ipcRenderer.invoke("activate-license", key),
  getSupabaseConfig: () => import_electron.ipcRenderer.invoke("get-supabase-config"),
  getDbConnectionState: () => import_electron.ipcRenderer.invoke("get-db-connection-state"),
  getDbStatus: () => import_electron.ipcRenderer.invoke("get-db-status"),
  triggerDbReconcile: () => import_electron.ipcRenderer.invoke("trigger-db-reconcile"),
  triggerRetentionCleanup: () => import_electron.ipcRenderer.invoke("trigger-retention-cleanup"),
  triggerDbBootstrap: () => import_electron.ipcRenderer.invoke("trigger-db-bootstrap"),
  getDeviceSessions: (opts) => import_electron.ipcRenderer.invoke("get-device-sessions", opts),
  forceUpdateAll: (opts) => import_electron.ipcRenderer.invoke("force-update-all", opts),
  clearDatabase: (opts) => import_electron.ipcRenderer.invoke("clear-database", opts),
  // Internal Chat
  getChatMessages: (params) => import_electron.ipcRenderer.invoke("get-chat-messages", params),
  sendChatMessage: (msg) => import_electron.ipcRenderer.invoke("send-chat-message", msg),
  pickChatFile: () => import_electron.ipcRenderer.invoke("pick-chat-file"),
  // Product Search
  searchProductsDetailed: (query) => import_electron.ipcRenderer.invoke("search-products-detailed", query),
  // User Presence & Typing
  updateUserPresence: (userId) => import_electron.ipcRenderer.invoke("update-user-presence", userId),
  getOnlineUsers: () => import_electron.ipcRenderer.invoke("get-online-users"),
  setTypingStatus: (params) => import_electron.ipcRenderer.invoke("set-typing-status", params),
  getTypingStatus: (params) => import_electron.ipcRenderer.invoke("get-typing-status", params),
  // WooCommerce CSV Import
  importWooCommerceCSV: (csvFilePath) => import_electron.ipcRenderer.invoke("import-woocommerce-csv", csvFilePath),
  // Product Sync
  syncProductsToWebsite: () => import_electron.ipcRenderer.invoke("sync-products-to-website"),
  // Auto-Update
  checkForUpdate: () => import_electron.ipcRenderer.invoke("check-for-update"),
  downloadUpdate: () => import_electron.ipcRenderer.invoke("download-update"),
  installUpdate: () => import_electron.ipcRenderer.invoke("install-update"),
  getAppVersion: () => import_electron.ipcRenderer.invoke("get-app-version"),
  getRuntimeEnvironment: () => import_electron.ipcRenderer.invoke("get-runtime-environment"),
  onUpdateStatus: (callback) => {
    import_electron.ipcRenderer.on("update-status", (_event, data) => callback(data));
    return () => {
      import_electron.ipcRenderer.removeAllListeners("update-status");
    };
  },
  // Network Setup
  getNetworkConfig: () => import_electron.ipcRenderer.invoke("get-network-config"),
  saveNetworkConfig: (config) => import_electron.ipcRenderer.invoke("save-network-config", config),
  testServerConnection: (data) => import_electron.ipcRenderer.invoke("test-server-connection", data),
  getLocalIp: () => import_electron.ipcRenderer.invoke("get-local-ip"),
  restartApp: () => import_electron.ipcRenderer.invoke("restart-app"),
  onRedirect: (callback) => {
    import_electron.ipcRenderer.on("redirect-to", (_event, path) => callback(path));
    return () => {
      import_electron.ipcRenderer.removeAllListeners("redirect-to");
    };
  },
  // Database Health
  pingSupabase: () => import_electron.ipcRenderer.invoke("ping-supabase"),
  checkWebsiteStatus: () => import_electron.ipcRenderer.invoke("check-website-status"),
  // ─── EMAIL ───
  emailGetInbox: (userId) => import_electron.ipcRenderer.invoke("email-get-inbox", userId),
  emailGetSent: (userId) => import_electron.ipcRenderer.invoke("email-get-sent", userId),
  emailSend: (data) => import_electron.ipcRenderer.invoke("email-send", data),
  emailMarkRead: (emailId) => import_electron.ipcRenderer.invoke("email-mark-read", emailId),
  emailDelete: (data) => import_electron.ipcRenderer.invoke("email-delete", data),
  // MAKE Module — Metal Furniture Orders
  getMakeOrders: () => import_electron.ipcRenderer.invoke("get-make-orders"),
  createMakeOrder: (order) => import_electron.ipcRenderer.invoke("create-make-order", order),
  updateMakeOrderStatus: (data) => import_electron.ipcRenderer.invoke("update-make-order-status", data),
  getMakeOrderUpdates: (orderId) => import_electron.ipcRenderer.invoke("get-make-order-updates", orderId),
  deleteMakeOrder: (id) => import_electron.ipcRenderer.invoke("delete-make-order", id),
  makeDeleteOrder: (orderId) => import_electron.ipcRenderer.invoke("make-delete-order", orderId),
  getMakeFurnitureNames: () => import_electron.ipcRenderer.invoke("get-make-furniture-names"),
  // Make — PDF Attachments & Invoice Attachments
  makeUploadPdf: (data) => import_electron.ipcRenderer.invoke("make-upload-pdf", data),
  makeGetPdfUrls: (orderId) => import_electron.ipcRenderer.invoke("make-get-pdf-urls", orderId),
  makeDeletePdf: (data) => import_electron.ipcRenderer.invoke("make-delete-pdf", data),
  makeDownloadPdf: (data) => import_electron.ipcRenderer.invoke("make-download-pdf", data),
  makeResolveAttachmentUrl: (url) => import_electron.ipcRenderer.invoke("make-resolve-attachment-url", url),
  makeUploadItemPdf: (data) => import_electron.ipcRenderer.invoke("make-upload-item-pdf", data),
  makeDeleteItemPdf: (data) => import_electron.ipcRenderer.invoke("make-delete-item-pdf", data),
  makePickAndUploadDrawing: (data) => import_electron.ipcRenderer.invoke("make-pick-and-upload-drawing", data),
  makePickAndUploadStagePhoto: (data) => import_electron.ipcRenderer.invoke("make-pick-and-upload-stage-photo", data),
  makePickAndUploadInvoiceAttachment: (data) => import_electron.ipcRenderer.invoke("make-pick-and-upload-invoice-attachment", data),
  makePickAndUploadBlueprint: (data) => import_electron.ipcRenderer.invoke("make-pick-and-upload-blueprint", data),
  makePickAndUploadProductDrawing: (data) => import_electron.ipcRenderer.invoke("make-pick-and-upload-product-drawing", data),
  makeUploadInvoiceAttachmentBuffer: (data) => import_electron.ipcRenderer.invoke("make-upload-invoice-attachment-buffer", data),
  makeAssociateOrderAttachment: (data) => import_electron.ipcRenderer.invoke("make-associate-order-attachment", data),
  // Make — Parts / Dimensions
  makeGetOrderParts: (orderId) => import_electron.ipcRenderer.invoke("make-get-order-parts", orderId),
  makeUpsertPart: (part) => import_electron.ipcRenderer.invoke("make-upsert-part", part),
  makeDeletePart: (partId) => import_electron.ipcRenderer.invoke("make-delete-part", partId),
  // Make — Alteration
  makeAlterOrder: (data) => import_electron.ipcRenderer.invoke("make-alter-order", data),
  makeGetAlterationLog: (orderId) => import_electron.ipcRenderer.invoke("make-get-alteration-log", orderId),
  getSalesmen: () => import_electron.ipcRenderer.invoke("get-salesmen"),
  approveMakeOrder: (data) => import_electron.ipcRenderer.invoke("approve-make-order", data),
  setMakeOrderPrice: (data) => import_electron.ipcRenderer.invoke("set-make-order-price", data),
  markCustomizationPaid: (data) => import_electron.ipcRenderer.invoke("mark-customization-paid", data),
  // Make — Dashboard
  makeGetDashboardStats: () => import_electron.ipcRenderer.invoke("make-get-dashboard-stats"),
  // Make — Customized Product Catalog & Global Attributes
  makeGetCatalogProducts: (params) => import_electron.ipcRenderer.invoke("make-get-catalog-products", params),
  makeSearchProducts: (params) => import_electron.ipcRenderer.invoke("make-search-products", params),
  makeSearchOrders: (params) => import_electron.ipcRenderer.invoke("make-search-orders", params),
  makeGetNextOrderNumber: () => import_electron.ipcRenderer.invoke("make-get-next-order-number"),
  makeSaveCatalogProduct: (product) => import_electron.ipcRenderer.invoke("make-save-catalog-product", product),
  makeDeleteCatalogProduct: (id) => import_electron.ipcRenderer.invoke("make-delete-catalog-product", id),
  makeSaveSpec: (spec) => import_electron.ipcRenderer.invoke("make-save-spec", spec),
  makeDeleteSpec: (id) => import_electron.ipcRenderer.invoke("make-delete-spec", id),
  makeSaveSize: (size) => import_electron.ipcRenderer.invoke("make-save-size", size),
  makeDeleteSize: (id) => import_electron.ipcRenderer.invoke("make-delete-size", id),
  makeSaveColor: (color) => import_electron.ipcRenderer.invoke("make-save-color", color),
  makeDeleteColor: (id) => import_electron.ipcRenderer.invoke("make-delete-color", id),
  makeDeleteCategory: (id) => import_electron.ipcRenderer.invoke("make-delete-category", id),
  makeGetGlobalAttributes: () => import_electron.ipcRenderer.invoke("make-get-global-attributes"),
  makeSaveGlobalAttribute: (data) => import_electron.ipcRenderer.invoke("make-save-global-attribute", data),
  makeAssignProductAttributes: (data) => import_electron.ipcRenderer.invoke("make-assign-product-attributes", data),
  makeGetProductPurchaseHistory: (productId) => import_electron.ipcRenderer.invoke("make-get-product-purchase-history", productId),
  // Make — Multi-Item Orders, Pricing & Versioning
  makeGetOrderItems: (orderId) => import_electron.ipcRenderer.invoke("make-get-order-items", orderId),
  makeRemoveOrderItem: (data) => import_electron.ipcRenderer.invoke("make-remove-order-item", data),
  makeUpdateOrderItemQuantity: (data) => import_electron.ipcRenderer.invoke("make-update-order-item-quantity", data),
  makeDesignerSaveSpecsAndPricing: (data) => import_electron.ipcRenderer.invoke("make-designer-save-specs-and-pricing", data),
  makeGetOrderVersions: (orderId) => import_electron.ipcRenderer.invoke("make-get-order-versions", orderId),
  makeGetVersionDiff: (orderIdOrData, fromVersion, toVersion) => {
    const payload = typeof orderIdOrData === "object" && orderIdOrData !== null ? orderIdOrData : { orderId: orderIdOrData, fromVersion, toVersion };
    return import_electron.ipcRenderer.invoke("make-get-version-diff", payload);
  },
  makeUpdateProductionStage: (data) => import_electron.ipcRenderer.invoke("make-update-production-stage", data),
  makeSearchCustomers: (query) => import_electron.ipcRenderer.invoke("make-search-customers", query),
  makeGetCustomerDetails: (customerId) => import_electron.ipcRenderer.invoke("make-get-customer-details", customerId),
  makeRequestProductionApproval: (data) => import_electron.ipcRenderer.invoke("make-request-production-approval", data),
  makeDecideProductionApproval: (data) => import_electron.ipcRenderer.invoke("make-decide-production-approval", data),
  makeRecordOrderPayment: (data) => import_electron.ipcRenderer.invoke("make-record-order-payment", data),
  makeGetOrderPayments: (orderId) => import_electron.ipcRenderer.invoke("make-get-order-payments", orderId),
  makeCreateCostingRequest: (data) => import_electron.ipcRenderer.invoke("make-create-costing-request", data),
  onMakeUploadProgress: (callback) => {
    const handler = (_event, progress) => callback(progress);
    import_electron.ipcRenderer.on("make-upload-progress", handler);
    return () => import_electron.ipcRenderer.removeListener("make-upload-progress", handler);
  },
  makeGetCostingRequests: () => import_electron.ipcRenderer.invoke("make-get-costing-requests"),
  makeUploadCostingRequestFile: (data) => import_electron.ipcRenderer.invoke("make-upload-costing-request-file", data),
  makeUploadCostingRequestItemFile: (data) => import_electron.ipcRenderer.invoke("make-upload-costing-request-item-file", data),
  makeRemoveCostingRequestAttachment: (data) => import_electron.ipcRenderer.invoke("make-remove-costing-request-attachment", data),
  makePickCostingProductAsset: (data) => import_electron.ipcRenderer.invoke("make-pick-costing-product-asset", data),
  makeCompleteCostingRequestItem: (data) => import_electron.ipcRenderer.invoke("make-complete-costing-request-item", data),
  makeDeleteCostingRequest: (data) => import_electron.ipcRenderer.invoke("make-delete-costing-request", data),
  makeOrderFromCostingRequest: (payload) => import_electron.ipcRenderer.invoke("make-order-from-costing-request", payload),
  // License — Cloud
  checkLicenseCloud: () => import_electron.ipcRenderer.invoke("check-license-cloud"),
  activateLicenseCloud: (data) => import_electron.ipcRenderer.invoke("activate-license-cloud", data),
  // Printing
  getPrinters: () => import_electron.ipcRenderer.invoke("get-printers"),
  // System Audit Log
  getAuditLog: (params) => import_electron.ipcRenderer.invoke("get-audit-log", params),
  // Bill Alter Approval
  stageBillAlteration: (data) => import_electron.ipcRenderer.invoke("stage-bill-alteration", data),
  getPendingAlterations: () => import_electron.ipcRenderer.invoke("get-pending-alterations"),
  approveAlteration: (data) => import_electron.ipcRenderer.invoke("approve-alteration", data),
  rejectAlteration: (data) => import_electron.ipcRenderer.invoke("reject-alteration", data),
  // Shipping
  addBillShipping: (data) => import_electron.ipcRenderer.invoke("add-bill-shipping", data),
  getBillShipping: (billId) => import_electron.ipcRenderer.invoke("get-bill-shipping", billId),
  getAllShipments: (params) => import_electron.ipcRenderer.invoke("get-all-shipments", params),
  getShipmentHistory: (shipmentId) => import_electron.ipcRenderer.invoke("get-shipment-history", shipmentId),
  updateShipmentStatus: (data) => import_electron.ipcRenderer.invoke("update-shipment-status", data),
  uploadPackagingImage: (data) => import_electron.ipcRenderer.invoke("upload-packaging-image", data),
  // License Key
  getMachineId: () => import_electron.ipcRenderer.invoke("get-machine-id"),
  checkLicense: () => import_electron.ipcRenderer.invoke("check-license"),
  // Database Backup
  createDbBackup: () => import_electron.ipcRenderer.invoke("create-db-backup"),
  listDbBackups: () => import_electron.ipcRenderer.invoke("list-db-backups"),
  restoreDbBackup: (name) => import_electron.ipcRenderer.invoke("restore-db-backup", name),
  // Database Monitoring
  getDbMonitoring: () => import_electron.ipcRenderer.invoke("get-db-monitoring"),
  // ─── HRM MODULE ───
  hrmGetEmployees: () => import_electron.ipcRenderer.invoke("hrm-get-employees"),
  hrmUpsertEmployee: (emp) => import_electron.ipcRenderer.invoke("hrm-upsert-employee", emp),
  hrmDeleteEmployee: (id) => import_electron.ipcRenderer.invoke("hrm-delete-employee", id),
  hrmGetAttendance: (data) => import_electron.ipcRenderer.invoke("hrm-get-attendance", data),
  hrmMarkAttendance: (att) => import_electron.ipcRenderer.invoke("hrm-mark-attendance", att),
  hrmGetLeaves: () => import_electron.ipcRenderer.invoke("hrm-get-leaves"),
  hrmRequestLeave: (leave) => import_electron.ipcRenderer.invoke("hrm-request-leave", leave),
  hrmUpdateLeaveStatus: (data) => import_electron.ipcRenderer.invoke("hrm-update-leave-status", data),
  hrmGetPayroll: (data) => import_electron.ipcRenderer.invoke("hrm-get-payroll", data),
  hrmGeneratePayroll: (pr) => import_electron.ipcRenderer.invoke("hrm-generate-payroll", pr),
  hrmMarkPayrollPaid: (id) => import_electron.ipcRenderer.invoke("hrm-mark-payroll-paid", id),
  hrmGetHolidays: () => import_electron.ipcRenderer.invoke("hrm-get-holidays"),
  hrmUpsertHoliday: (data) => import_electron.ipcRenderer.invoke("hrm-upsert-holiday", data),
  hrmDeleteHoliday: (id) => import_electron.ipcRenderer.invoke("hrm-delete-holiday", id),
  // ─── CRM MODULE ───
  crmGetCustomers: () => import_electron.ipcRenderer.invoke("crm-get-customers"),
  crmUpsertCustomer: (cust) => import_electron.ipcRenderer.invoke("crm-upsert-customer", cust),
  crmGetTrackingLogs: (data) => import_electron.ipcRenderer.invoke("crm-get-tracking-logs", data),
  crmAddTrackingLog: (log) => import_electron.ipcRenderer.invoke("crm-add-tracking-log", log),
  // ─── QUOTATION MODULE ───
  createQuotation: (payload) => import_electron.ipcRenderer.invoke("create-quotation", payload),
  getQuotations: () => import_electron.ipcRenderer.invoke("get-quotations"),
  getQuotation: (id) => import_electron.ipcRenderer.invoke("get-quotation", id),
  deleteQuotation: (id) => import_electron.ipcRenderer.invoke("delete-quotation", id),
  // ─── CUSTOMER LEDGER & EXCHANGES ───
  getCustomerLedgerList: (opts) => import_electron.ipcRenderer.invoke("get-customer-ledger-list", opts),
  getCustomerLedgerDetail: (id) => import_electron.ipcRenderer.invoke("get-customer-ledger-detail", id),
  addCustomerPayment: (payment) => import_electron.ipcRenderer.invoke("add-customer-payment", payment),
  addCustomerAddress: (address) => import_electron.ipcRenderer.invoke("add-customer-address", address),
  createExchangeOrder: (exchange) => import_electron.ipcRenderer.invoke("create-exchange-order", exchange),
  getExchangeOrders: () => import_electron.ipcRenderer.invoke("get-exchange-orders"),
  getExchangeDetails: (id) => import_electron.ipcRenderer.invoke("get-exchange-details", id),
  // ─── CACHE & PERFORMANCE ───
  /** Trigger post-login data preload. Called once after successful login. */
  preloadCache: () => import_electron.ipcRenderer.invoke("preload-cache"),
  /** Subscribe to cache loading progress. Returns unsubscribe function. */
  onCacheProgress: (callback) => {
    const handler = (_, data) => callback(data);
    import_electron.ipcRenderer.on("cache-load-progress", handler);
    return () => import_electron.ipcRenderer.removeListener("cache-load-progress", handler);
  },
  getCacheStats: () => import_electron.ipcRenderer.invoke("get-cache-stats"),
  // ─── WRITE QUEUE ───
  /** Poll write queue stats (pending count). */
  getQueueStats: () => import_electron.ipcRenderer.invoke("get-queue-stats"),
  onWriteQueueStatus: (callback) => {
    const handler = (_, data) => callback(data);
    import_electron.ipcRenderer.on("write-queue-status", handler);
    return () => import_electron.ipcRenderer.removeListener("write-queue-status", handler);
  },
  onDataUpdated: (callback) => {
    const handler = (_, table) => callback(table);
    import_electron.ipcRenderer.on("data-updated", handler);
    return () => import_electron.ipcRenderer.removeListener("data-updated", handler);
  },
  // ─── AI MARKET ANALYSIS ───
  saveAiKey: (key) => import_electron.ipcRenderer.invoke("save-ai-key", key),
  getAiKey: () => import_electron.ipcRenderer.invoke("get-ai-key"),
  // CRUD for competitor URLs
  getCompetitorUrls: (productId) => import_electron.ipcRenderer.invoke("get-competitor-urls", productId),
  addCompetitorUrl: (data) => import_electron.ipcRenderer.invoke("add-competitor-url", data),
  deleteCompetitorUrl: (id) => import_electron.ipcRenderer.invoke("delete-competitor-url", id),
  // Trigger Agent & History
  runAutoPriceScan: (productId) => import_electron.ipcRenderer.invoke("run-auto-price-scan", productId),
  getMarketAnalysisHistory: (productId) => import_electron.ipcRenderer.invoke("get-market-analysis-history", productId),
  // ─── PAYMENT METHODS ───
  getPaymentMethods: () => import_electron.ipcRenderer.invoke("get-payment-methods"),
  createPaymentMethod: (method) => import_electron.ipcRenderer.invoke("create-payment-method", method),
  updatePaymentMethod: (method) => import_electron.ipcRenderer.invoke("update-payment-method", method),
  deletePaymentMethod: (id) => import_electron.ipcRenderer.invoke("delete-payment-method", id),
  verifyBillPayment: (data) => import_electron.ipcRenderer.invoke("verify-bill-payment", data),
  // ─── POLICY ───
  getPolicy: () => import_electron.ipcRenderer.invoke("get-policy"),
  savePolicy: (policy) => import_electron.ipcRenderer.invoke("save-policy", policy),
  // ─── LICENSE GENERATOR (Superadmin only) ───
  generateLicenseKey: (data) => import_electron.ipcRenderer.invoke("generate-license-key", data),
  // ─── WINDOW CONTROLS ───
  setTheme: (theme) => import_electron.ipcRenderer.invoke("set-theme", theme),
  // ─── PURCHASE REQUISITIONS ───
  getPurchaseRequisitions: (filters) => import_electron.ipcRenderer.invoke("get-purchase-requisitions", filters),
  getPurchaseRequisitionById: (id) => import_electron.ipcRenderer.invoke("get-purchase-requisition-by-id", id),
  getPurchaseRequisitionHistory: (requisitionId) => import_electron.ipcRenderer.invoke("get-purchase-requisition-history", requisitionId),
  createPurchaseRequisition: (input) => import_electron.ipcRenderer.invoke("create-purchase-requisition", input),
  updatePurchaseRequisition: (id, updates) => import_electron.ipcRenderer.invoke("update-purchase-requisition", id, updates),
  approvePurchaseRequisition: (id, status, notes, performedByName) => import_electron.ipcRenderer.invoke("approve-purchase-requisition", id, status, notes, performedByName),
  submitPurchaseEstimates: (id, quotes, performedByName) => import_electron.ipcRenderer.invoke("submit-purchase-estimates", id, quotes, performedByName),
  getPurchaseRequisitionQuotes: (id) => import_electron.ipcRenderer.invoke("get-purchase-requisition-quotes", id),
  getProductPurchaseHistory: (productId) => import_electron.ipcRenderer.invoke("get-product-purchase-history", productId),
  auditReviewPurchaseRequisition: (id, status, notes, performedByName) => import_electron.ipcRenderer.invoke("audit-review-purchase-requisition", id, status, notes, performedByName),
  directorReviewPurchaseRequisition: (id, status, notes, performedByName) => import_electron.ipcRenderer.invoke("director-review-purchase-requisition", id, status, notes, performedByName),
  purchasePurchaseRequisition: (id, payload) => import_electron.ipcRenderer.invoke("purchase-purchase-requisition", id, payload),
  receivePurchaseRequisition: (id, performedByName) => import_electron.ipcRenderer.invoke("receive-purchase-requisition", id, performedByName),
  completePurchaseRequisition: (id, performedByName) => import_electron.ipcRenderer.invoke("complete-purchase-requisition", id, performedByName),
  deletePurchaseRequisition: (id, performedByName) => import_electron.ipcRenderer.invoke("delete-purchase-requisition", id, performedByName),
  // ─── SUPPLIER SETTLEMENTS ───
  getSupplierSettlements: (supplierLedgerId) => import_electron.ipcRenderer.invoke("get-supplier-settlements", supplierLedgerId),
  createSupplierSettlement: (settlement) => import_electron.ipcRenderer.invoke("create-supplier-settlement", settlement),
  getSupplierLedgerDetail: (id) => import_electron.ipcRenderer.invoke("get-supplier-ledger-detail", id),
  // ─── ERROR & DIAGNOSTICS TELEMETRY ───
  reportClientError: (payload) => {
    try {
      const sanitized = JSON.parse(JSON.stringify(payload, (_key, val) => {
        if (typeof val === "function" || val instanceof Event || val && typeof val === "object" && (val.nodeType || val.window === val)) {
          return void 0;
        }
        if (val instanceof Error) {
          return { message: val.message, stack: val.stack, name: val.name };
        }
        return val;
      }));
      return import_electron.ipcRenderer.invoke("report-client-error", sanitized);
    } catch {
      const msg = String(payload?.error?.message || payload?.error || payload?.message || payload || "");
      return import_electron.ipcRenderer.invoke("report-client-error", { error: { message: msg } });
    }
  },
  getTelemetryStatus: () => import_electron.ipcRenderer.invoke("get-telemetry-status"),
  setTelemetryEnabled: (enabled) => import_electron.ipcRenderer.invoke("set-telemetry-enabled", enabled),
  sendDiagnosticTest: () => import_electron.ipcRenderer.invoke("send-diagnostic-test"),
  exportDiagnosticLog: () => import_electron.ipcRenderer.invoke("export-diagnostic-log"),
  getAdminErrorReports: (params) => import_electron.ipcRenderer.invoke("get-admin-error-reports", params),
  pruneRemoteReports: (params) => import_electron.ipcRenderer.invoke("prune-remote-reports", params),
  // ─── MEDIA & IMAGE DIAGNOSTICS ───
  diagnoseImage: (rawSrc) => import_electron.ipcRenderer.invoke("diagnose-image", rawSrc),
  resolveImageSrc: (imagePath) => import_electron.ipcRenderer.invoke("resolve-image-src", imagePath),
  grantLocalMediaAccess: (filePath, ttlMs) => import_electron.ipcRenderer.invoke("grant-local-media-access", filePath, ttlMs),
  revokeLocalMediaAccess: (token) => import_electron.ipcRenderer.invoke("revoke-local-media-access", token),
  // ─── NAS SMART CONNECTION MANAGER ───
  getNasConnectionStatus: () => import_electron.ipcRenderer.invoke("get-nas-connection-status"),
  onNasConnectionStatusChanged: (callback) => {
    const handler = (_event, status) => callback(status);
    import_electron.ipcRenderer.on("nas-status-changed", handler);
    return () => import_electron.ipcRenderer.removeListener("nas-status-changed", handler);
  },
  // ─── WINDOWS NOTIFICATION SERVICE ───
  getNotificationSettings: () => import_electron.ipcRenderer.invoke("get-notification-settings"),
  updateNotificationSettings: (settings) => import_electron.ipcRenderer.invoke("update-notification-settings", settings),
  showWindowsNotification: (options) => import_electron.ipcRenderer.invoke("show-windows-notification", options),
  // ─── WATCHDOG & STABILITY ───
  getStabilityDiagnostics: () => import_electron.ipcRenderer.invoke("get-stability-diagnostics"),
  onWatchdogPing: (callback) => {
    const handler = () => callback();
    import_electron.ipcRenderer.on("watchdog-ping", handler);
    return () => import_electron.ipcRenderer.removeListener("watchdog-ping", handler);
  },
  sendWatchdogPong: () => {
    import_electron.ipcRenderer.send("watchdog-pong");
  },
  // ─── SMART FAILOVER, DURABLE OUTBOX & 1GB QUOTA ───
  getOutboxStatus: () => import_electron.ipcRenderer.invoke("get-outbox-status"),
  getDeadLetterOperations: () => import_electron.ipcRenderer.invoke("get-dead-letter-operations"),
  replayDeadLetterOperation: (id) => import_electron.ipcRenderer.invoke("replay-dead-letter-operation", id),
  replayAllDeadLetters: () => import_electron.ipcRenderer.invoke("replay-all-dead-letters"),
  getSupabaseQuotaStatus: () => import_electron.ipcRenderer.invoke("get-supabase-quota-status"),
  auditSupabaseQuota: () => import_electron.ipcRenderer.invoke("audit-supabase-quota"),
  getConsolidatedHealth: () => import_electron.ipcRenderer.invoke("get-consolidated-health"),
  getPendingUploads: () => import_electron.ipcRenderer.invoke("get-pending-uploads"),
  retryStagedUpload: (id) => import_electron.ipcRenderer.invoke("retry-staged-upload", id)
});
