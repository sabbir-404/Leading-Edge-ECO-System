import { contextBridge, ipcRenderer } from 'electron';

type AppActivity = { pendingCount: number; label: string; startedAt: number | null };
const appActivityListeners = new Set<(activity: AppActivity) => void>();
const pendingInvokes = new Map<number, { channel: string; startedAt: number }>();
let nextInvokeId = 0;
const describeActivity = (channel: string) => {
    if (/upload|attach|file/i.test(channel)) return 'Uploading or saving files…';
    if (/^(get|load|list|search|fetch|check|make-get|make-search|make-load)/i.test(channel)) return 'Loading data…';
    if (/^(create|save|update|delete|approve|alter|make-create|make-save|make-update|make-delete|make-approve)/i.test(channel)) return 'Saving changes…';
    return 'Working in the background…';
};
const publishAppActivity = () => {
    const pending = [...pendingInvokes.values()];
    const activity: AppActivity = {
        pendingCount: pending.length,
        label: pending.length ? describeActivity(pending[pending.length - 1].channel) : '',
        startedAt: pending.length ? Math.min(...pending.map(item => item.startedAt)) : null
    };
    for (const listener of appActivityListeners) {
        try { listener(activity); } catch { /* UI subscribers are isolated from IPC */ }
    }
};
const invokeIpc = ipcRenderer.invoke.bind(ipcRenderer);
(ipcRenderer as any).invoke = (channel: string, ...args: any[]) => {
    const id = ++nextInvokeId;
    pendingInvokes.set(id, { channel: String(channel), startedAt: Date.now() });
    publishAppActivity();
    return invokeIpc(channel, ...args).finally(() => {
        pendingInvokes.delete(id);
        publishAppActivity();
    });
};

contextBridge.exposeInMainWorld('electron', {
    onAppActivity: (callback: (activity: AppActivity) => void) => {
        appActivityListeners.add(callback);
        const current = [...pendingInvokes.values()];
        callback({
            pendingCount: current.length,
            label: current.length ? describeActivity(current[current.length - 1].channel) : '',
            startedAt: current.length ? Math.min(...current.map(item => item.startedAt)) : null
        });
        return () => appActivityListeners.delete(callback);
    },
    // Groups
    getGroups: () => ipcRenderer.invoke('get-groups'),
    createGroup: (group: any) => ipcRenderer.invoke('create-group', group),
    updateGroup: (id: number, group: any) => ipcRenderer.invoke('update-group', id, group),
    deleteGroup: (id: number) => ipcRenderer.invoke('delete-group', id),

    // Ledgers
    getLedgers: () => ipcRenderer.invoke('get-ledgers'),
    createLedger: (ledger: any) => ipcRenderer.invoke('create-ledger', ledger),
    deleteLedger: (id: number) => ipcRenderer.invoke('delete-ledger', id),

    // Vouchers
    getVouchers: () => ipcRenderer.invoke('get-vouchers'),
    createVoucher: (voucher: any) => ipcRenderer.invoke('create-voucher', voucher),
    deleteVoucher: (id: number) => ipcRenderer.invoke('delete-voucher', id),

    // Voucher Types
    getVoucherTypes: () => ipcRenderer.invoke('get-voucher-types'),
    createVoucherType: (payload: any) => ipcRenderer.invoke('create-voucher-type', payload),
    updateVoucherType: (id: number, payload: any) => ipcRenderer.invoke('update-voucher-type', id, payload),
    deleteVoucherType: (id: number) => ipcRenderer.invoke('delete-voucher-type', id),

    // Units
    getUnits: () => ipcRenderer.invoke('get-units'),
    createUnit: (unit: any) => ipcRenderer.invoke('create-unit', unit),
    deleteUnit: (id: number) => ipcRenderer.invoke('delete-unit', id),

    // Stock Groups
    getStockGroups: () => ipcRenderer.invoke('get-stock-groups'),
    createStockGroup: (group: any) => ipcRenderer.invoke('create-stock-group', group),
    updateStockGroup: (id: number, group: any) => ipcRenderer.invoke('update-stock-group', id, group),
    deleteStockGroup: (id: number) => ipcRenderer.invoke('delete-stock-group', id),

    // Stock Items
    getStockItems: () => ipcRenderer.invoke('get-stock-items'),
    createStockItem: (item: any) => ipcRenderer.invoke('create-stock-item', item),
    deleteStockItem: (id: number) => ipcRenderer.invoke('delete-stock-item', id),

    // Products
    getProducts: (opts?: any) => ipcRenderer.invoke('get-products', opts),
    getProduct: (id: number) => ipcRenderer.invoke('get-product', id),
    getProductLedgerDetail: (id: number) => ipcRenderer.invoke('get-product-ledger-detail', id),
    getProductRequisitionSummary: (productId: number, filters?: any) => ipcRenderer.invoke('get-product-requisition-summary', productId, filters),
    getProductPriceHistory: () => ipcRenderer.invoke('get-product-price-history'),
    createProduct: (product: any) => ipcRenderer.invoke('create-product', product),
    updateProduct: (product: any) => ipcRenderer.invoke('update-product', product),
    deleteProduct: (id: number, performedByName?: string, userRole?: string) => ipcRenderer.invoke('delete-product', id, performedByName, userRole),
    requestProductDeletion: (id: number, performedByName: string, notes: string) => ipcRenderer.invoke('request-product-deletion', id, performedByName, notes),
    approveProductDeletion: (id: number, performedByName: string) => ipcRenderer.invoke('approve-product-deletion', id, performedByName),
    rejectProductDeletion: (id: number) => ipcRenderer.invoke('reject-product-deletion', id),
    restoreProduct: (id: number) => ipcRenderer.invoke('restore-product', id),
    getProductModelRules: () => ipcRenderer.invoke('get-product-model-rules'),
    saveProductModelRule: (rule: any) => ipcRenderer.invoke('save-product-model-rule', rule),
    deleteProductModelRule: (id: number) => ipcRenderer.invoke('delete-product-model-rule', id),
    getProductOrigins: () => ipcRenderer.invoke('get-product-origins'),
    saveProductOrigin: (origin: any) => ipcRenderer.invoke('save-product-origin', origin),
    deleteProductOrigin: (id: number) => ipcRenderer.invoke('delete-product-origin', id),
    getProductAttributes: () => ipcRenderer.invoke('get-product-attributes'),
    saveProductAttribute: (attribute: any) => ipcRenderer.invoke('save-product-attribute', attribute),
    deleteProductAttribute: (id: number) => ipcRenderer.invoke('delete-product-attribute', id),
    getDamagedGoods: () => ipcRenderer.invoke('get-damaged-goods'),
    createDamagedGoods: (payload: any) => ipcRenderer.invoke('create-damaged-goods', payload),
    updateDamagedGoodsStatus: (id: number, status: string, payload?: any) => ipcRenderer.invoke('update-damaged-goods-status', id, status, payload),

    // Godowns / Warehouses
    getGodowns: () => ipcRenderer.invoke('get-godowns'),
    createGodown: (godown: any) => ipcRenderer.invoke('create-godown', godown),
    updateGodown: (godown: any) => ipcRenderer.invoke('update-godown', godown),
    deleteGodown: (id: number) => ipcRenderer.invoke('delete-godown', id),

    // Purchase Bills
    getPurchaseBills: () => ipcRenderer.invoke('get-purchase-bills'),
    createPurchaseBill: (bill: any) => ipcRenderer.invoke('create-purchase-bill', bill),
    deletePurchaseBill: (id: number) => ipcRenderer.invoke('delete-purchase-bill', id),

    // Users
    getUsers: (opts?: any) => ipcRenderer.invoke('get-users', opts),
    createUser: (user: any) => ipcRenderer.invoke('create-user', user),
    updateUser: (user: any) => ipcRenderer.invoke('update-user', user),
    deleteUser: (id: number) => ipcRenderer.invoke('delete-user', id),
    authenticateUser: (creds: any) => ipcRenderer.invoke('authenticate-user', creds),
    validateOperatorSession: () => ipcRenderer.invoke('validate-operator-session'),
    clearSession: () => ipcRenderer.invoke('clear-session'),
    getActiveSessions: () => ipcRenderer.invoke('get-active-sessions'),
    kickUserSession: (userId: number) => ipcRenderer.invoke('kick-user-session', userId),
    verifyAdminPassword: (data: any) => ipcRenderer.invoke('verify-admin-password', data),

    // User Groups
    getUserGroups: (opts?: any) => ipcRenderer.invoke('get-user-groups', opts),
    createUserGroup: (group: any) => ipcRenderer.invoke('create-user-group', group),
    updateUserGroup: (group: any) => ipcRenderer.invoke('update-user-group', group),
    deleteUserGroup: (id: number) => ipcRenderer.invoke('delete-user-group', id),

    // Permission Levels
    getPermissionLevels: () => ipcRenderer.invoke('get-permission-levels'),
    createPermissionLevel: (payload: any) => ipcRenderer.invoke('create-permission-level', payload),
    updatePermissionLevel: (payload: any) => ipcRenderer.invoke('update-permission-level', payload),
    deletePermissionLevel: (id: number) => ipcRenderer.invoke('delete-permission-level', id),

    // Notifications
    getNotifications: (userId: number) => ipcRenderer.invoke('get-notifications', userId),
    sendNotification: (notification: any) => ipcRenderer.invoke('send-notification', notification),
    markNotificationRead: (id: number) => ipcRenderer.invoke('mark-notification-read', id),
    markAllNotificationsRead: (userId: number) => ipcRenderer.invoke('mark-all-notifications-read', userId),
    deleteNotification: (id: number) => ipcRenderer.invoke('delete-notification', id),
    clearAllNotifications: (userId: number) => ipcRenderer.invoke('clear-all-notifications', userId),

    // Image Picker
    pickImage: () => ipcRenderer.invoke('pick-image'),

    // Companies
    getCompanies: () => ipcRenderer.invoke('get-companies'),
    createCompany: (company: any) => ipcRenderer.invoke('create-company', company),

    // Dashboard
    getDashboardStats: () => ipcRenderer.invoke('get-dashboard-stats'),

    // Settings
    getSettings: () => ipcRenderer.invoke('get-settings'),
    updateSettings: (settings: any) => ipcRenderer.invoke('update-settings', settings),

    // Website (MySQL)
    websiteGetProducts: () => ipcRenderer.invoke('website-get-products'),
    websiteGetOrders: () => ipcRenderer.invoke('website-get-orders'),
    websiteUpdateOrder: (order: any) => ipcRenderer.invoke('website-update-order', order),
    websiteGetCategories: () => ipcRenderer.invoke('website-get-categories'),
    websiteGetStats: () => ipcRenderer.invoke('website-get-stats'), // Legacy, can keep or remove if unused
    websiteGetDashboardData: () => ipcRenderer.invoke('website-get-dashboard-data'),

    // Website Products
    websiteCreateProduct: (product: any) => ipcRenderer.invoke('website-create-product', product),
    websiteUpdateProduct: (product: any) => ipcRenderer.invoke('website-update-product', product),
    websiteDeleteProduct: (id: string) => ipcRenderer.invoke('website-delete-product', id),
    websiteDeleteProductsBulk: (ids: string[]) => ipcRenderer.invoke('website-delete-products-bulk', ids),
    websiteUpdateProductStatusBulk: (ids: string[], isVisible: boolean) => ipcRenderer.invoke('website-update-product-status-bulk', { ids, isVisible }),

    // Website Orders
    websiteCreateOrder: (order: any) => ipcRenderer.invoke('website-create-order', order),

    // Website Users
    websiteGetUsers: () => ipcRenderer.invoke('website-get-users'),

    // Reports
    reportTrialBalance: () => ipcRenderer.invoke('report-trial-balance'),
    reportBalanceSheet: () => ipcRenderer.invoke('report-balance-sheet'),
    reportProfitAndLoss: () => ipcRenderer.invoke('report-profit-and-loss'),
    reportStockSummary: () => ipcRenderer.invoke('report-stock-summary'),
    reportDayBook: (params: any) => ipcRenderer.invoke('report-day-book', params),

    // Billing / POS
    searchBillingCustomers: (query: string) => ipcRenderer.invoke('search-billing-customers', query),
    createBillingCustomer: (customer: any) => ipcRenderer.invoke('create-billing-customer', customer),
    deleteBillingCustomer: (id: number) => ipcRenderer.invoke('delete-billing-customer', id),
    createBill: (bill: any) => ipcRenderer.invoke('create-bill', bill),
    getBills: (opts?: any) => ipcRenderer.invoke('get-bills', opts),
    getBillDetails: (id: number) => ipcRenderer.invoke('get-bill-details', id),
    updateBill: (bill: any) => ipcRenderer.invoke('update-bill', bill),
    getBillAudit: (billId: number) => ipcRenderer.invoke('get-bill-audit', billId),
    changePassword: (data: any) => ipcRenderer.invoke('change-password', data),
    getMyProfile: () => ipcRenderer.invoke('get-my-profile'),
    uploadMyAvatar: (payload: { base64: string; filename?: string }) => ipcRenderer.invoke('upload-my-avatar', payload),
    removeMyAvatar: () => ipcRenderer.invoke('remove-my-avatar'),
    recordUserActivity: (payload: any) => ipcRenderer.invoke('record-user-activity', payload),
    getMyActivityLogs: (filters?: any) => ipcRenderer.invoke('get-my-activity-logs', filters),
    getAdminActivityLogs: (filters?: any) => ipcRenderer.invoke('get-admin-activity-logs', filters),

    // --- PHASE 2: Website Expansion ---

    // Categories
    websiteCreateCategory: (cat: any) => ipcRenderer.invoke('website-create-category', cat),
    websiteUpdateCategory: (cat: any) => ipcRenderer.invoke('website-update-category', cat),
    websiteDeleteCategory: (id: string) => ipcRenderer.invoke('website-delete-category', id),

    // Projects
    websiteGetProjects: () => ipcRenderer.invoke('website-get-projects'),
    websiteCreateProject: (p: any) => ipcRenderer.invoke('website-create-project', p),
    websiteUpdateProject: (p: any) => ipcRenderer.invoke('website-update-project', p),
    websiteDeleteProject: (id: string) => ipcRenderer.invoke('website-delete-project', id),

    // Pages
    websiteGetPages: () => ipcRenderer.invoke('website-get-pages'),
    websiteCreatePage: (p: any) => ipcRenderer.invoke('website-create-page', p),
    websiteUpdatePage: (p: any) => ipcRenderer.invoke('website-update-page', p),
    websiteDeletePage: (id: string) => ipcRenderer.invoke('website-delete-page', id),

    // Media
    websiteGetMedia: () => ipcRenderer.invoke('website-get-media'),

    // Shipping
    websiteGetShippingAreas: () => ipcRenderer.invoke('website-get-shipping-areas'),
    websiteCreateShippingArea: (a: any) => ipcRenderer.invoke('website-create-shipping-area', a),
    websiteDeleteShippingArea: (id: string) => ipcRenderer.invoke('website-delete-shipping-area', id),
    websiteGetShippingMethods: () => ipcRenderer.invoke('website-get-shipping-methods'),
    websiteCreateShippingMethod: (m: any) => ipcRenderer.invoke('website-create-shipping-method', m),
    websiteUpdateShippingMethod: (m: any) => ipcRenderer.invoke('website-update-shipping-method', m),
    websiteDeleteShippingMethod: (id: string) => ipcRenderer.invoke('website-delete-shipping-method', id),

    // Newsletter
    websiteGetNewsletters: () => ipcRenderer.invoke('website-get-newsletters'),

    // Config
    websiteGetConfig: () => ipcRenderer.invoke('website-get-config'),
    websiteUpdateConfig: (config: any) => ipcRenderer.invoke('website-update-config', config),
    saveSupabaseConfig: (config: any) => ipcRenderer.invoke('save-supabase-config', config),
    getPreloginConnectionStatus: () => ipcRenderer.invoke('get-prelogin-connection-status'),
    saveInitialWorkstationConfig: (config: any) => ipcRenderer.invoke('save-initial-workstation-config', config),
    getDeviceId: () => ipcRenderer.invoke('get-device-id'),
    activateLicense: (key: string) => ipcRenderer.invoke('activate-license', key),
    getSupabaseConfig: () => ipcRenderer.invoke('get-supabase-config'),
    getDbConnectionState: () => ipcRenderer.invoke('get-db-connection-state'),
    getDbStatus: () => ipcRenderer.invoke('get-db-status'),
    triggerDbReconcile: () => ipcRenderer.invoke('trigger-db-reconcile'),
    triggerRetentionCleanup: () => ipcRenderer.invoke('trigger-retention-cleanup'),
    triggerDbBootstrap: () => ipcRenderer.invoke('trigger-db-bootstrap'),
    getDeviceSessions: (opts?: any) => ipcRenderer.invoke('get-device-sessions', opts),
    forceUpdateAll: (opts?: any) => ipcRenderer.invoke('force-update-all', opts),
    clearDatabase: (opts?: any) => ipcRenderer.invoke('clear-database', opts),

    // Internal Chat
    getChatMessages: (params: any) => ipcRenderer.invoke('get-chat-messages', params),
    sendChatMessage: (msg: any) => ipcRenderer.invoke('send-chat-message', msg),
    pickChatFile: () => ipcRenderer.invoke('pick-chat-file'),

    // Product Search
    searchProductsDetailed: (query: string) => ipcRenderer.invoke('search-products-detailed', query),

    // User Presence & Typing
    updateUserPresence: (userId: number) => ipcRenderer.invoke('update-user-presence', userId),
    getOnlineUsers: () => ipcRenderer.invoke('get-online-users'),
    setTypingStatus: (params: any) => ipcRenderer.invoke('set-typing-status', params),
    getTypingStatus: (params: any) => ipcRenderer.invoke('get-typing-status', params),

    // WooCommerce CSV Import
    importWooCommerceCSV: (csvFilePath: string) => ipcRenderer.invoke('import-woocommerce-csv', csvFilePath),

    // Product Sync
    syncProductsToWebsite: () => ipcRenderer.invoke('sync-products-to-website'),

    // Auto-Update
    checkForUpdate: () => ipcRenderer.invoke('check-for-update'),
    downloadUpdate: () => ipcRenderer.invoke('download-update'),
    openUpdateReleasePage: (url?: string) => ipcRenderer.invoke('open-update-release-page', url),
    installUpdate: () => ipcRenderer.invoke('install-update'),
    getAppVersion: () => ipcRenderer.invoke('get-app-version'),
    getRuntimeEnvironment: () => ipcRenderer.invoke('get-runtime-environment'),
    onUpdateStatus: (callback: (data: any) => void) => {
        ipcRenderer.on('update-status', (_event, data) => callback(data));
        return () => { ipcRenderer.removeAllListeners('update-status'); };
    },

    // Network Setup
    getNetworkConfig: () => ipcRenderer.invoke('get-network-config'),
    saveNetworkConfig: (config: any) => ipcRenderer.invoke('save-network-config', config),
    testServerConnection: (data: any) => ipcRenderer.invoke('test-server-connection', data),
    getLocalIp: () => ipcRenderer.invoke('get-local-ip'),
    restartApp: () => ipcRenderer.invoke('restart-app'),
    onRedirect: (callback: (path: string) => void) => {
        ipcRenderer.on('redirect-to', (_event, path) => callback(path));
        return () => { ipcRenderer.removeAllListeners('redirect-to'); };
    },

    // Database Health (Superadmin only in main process)
    pingSupabase: () => ipcRenderer.invoke('ping-supabase'),
    checkWebsiteStatus: () => ipcRenderer.invoke('check-website-status'),
    getSuperadminDatabaseStatus: (opts?: { forceRefresh?: boolean }) => ipcRenderer.invoke('get-superadmin-database-status', opts),

    // ─── EMAIL ───
    emailGetInbox: (userId: number) => ipcRenderer.invoke('email-get-inbox', userId),
    emailGetSent: (userId: number) => ipcRenderer.invoke('email-get-sent', userId),
    emailSend: (data: any) => ipcRenderer.invoke('email-send', data),
    emailMarkRead: (emailId: number) => ipcRenderer.invoke('email-mark-read', emailId),
    emailDelete: (data: any) => ipcRenderer.invoke('email-delete', data),

    // MAKE Module — Metal Furniture Orders
    getMakeOrders: () => ipcRenderer.invoke('get-make-orders'),
    createMakeOrder: (order: any) => ipcRenderer.invoke('create-make-order', order),
    updateMakeOrderStatus: (data: any) => ipcRenderer.invoke('update-make-order-status', data),
    getMakeOrderUpdates: (orderId: number) => ipcRenderer.invoke('get-make-order-updates', orderId),
    deleteMakeOrder: (id: number | string) => ipcRenderer.invoke('delete-make-order', id),
    makeDeleteOrder: (orderId: number | string) => ipcRenderer.invoke('make-delete-order', orderId),
    makeCancelOrder: (data: { orderId: number | string; reason: string; idempotencyKey?: string; expectedUpdatedAt?: string | null; expectedVersion?: number | null }) => ipcRenderer.invoke('make-cancel-order', data),
    getMakeFurnitureNames: () => ipcRenderer.invoke('get-make-furniture-names'),
    // Make — PDF Attachments & Invoice Attachments
    makeUploadPdf: (data: any) => ipcRenderer.invoke('make-upload-pdf', data),
    makeGetPdfUrls: (orderId: number | string) => ipcRenderer.invoke('make-get-pdf-urls', orderId),
    makeDeletePdf: (data: any) => ipcRenderer.invoke('make-delete-pdf', data),
    makeDownloadPdf: (data: any) => ipcRenderer.invoke('make-download-pdf', data),
    makeResolveAttachmentUrl: (url: string) => ipcRenderer.invoke('make-resolve-attachment-url', url),
    makeUploadItemPdf: (data: any) => ipcRenderer.invoke('make-upload-item-pdf', data),
    makeDeleteItemPdf: (data: any) => ipcRenderer.invoke('make-delete-item-pdf', data),
    makePickAndUploadDrawing: (data: { orderId: number | string; itemId?: number | string }) => ipcRenderer.invoke('make-pick-and-upload-drawing', data),
    makePickAndUploadStagePhoto: (data: { orderId: number | string }) => ipcRenderer.invoke('make-pick-and-upload-stage-photo', data),
    makePickAndUploadInvoiceAttachment: (data?: { orderId?: number | string }) => ipcRenderer.invoke('make-pick-and-upload-invoice-attachment', data),
    makePickAndUploadBlueprint: (data?: { productId?: number | string }) => ipcRenderer.invoke('make-pick-and-upload-blueprint', data),
    makePickAndUploadProductDrawing: (data?: { productId?: number | string }) => ipcRenderer.invoke('make-pick-and-upload-product-drawing', data),
    makeUploadInvoiceAttachmentBuffer: (data: { fileName: string; fileBase64: string; attachmentType?: 'cad' | 'invoice_attachment'; orderId?: number | string; itemId?: number | string }) => ipcRenderer.invoke('make-upload-invoice-attachment-buffer', data),
    makeAssociateOrderAttachment: (data: { uploadId: string; orderId: number | string; itemId: number | string; fileRef: string }) => ipcRenderer.invoke('make-associate-order-attachment', data),
    // Make — Parts / Dimensions
    makeGetOrderParts: (orderId: number | string) => ipcRenderer.invoke('make-get-order-parts', orderId),
    makeUpsertPart: (part: any) => ipcRenderer.invoke('make-upsert-part', part),
    makeDeletePart: (partId: number | string) => ipcRenderer.invoke('make-delete-part', partId),
    // Make — Alteration
    makeAlterOrder: (data: any) => ipcRenderer.invoke('make-alter-order', data),
    makeGetAlterationLog: (orderId: number | string) => ipcRenderer.invoke('make-get-alteration-log', orderId),
    getSalesmen: () => ipcRenderer.invoke('get-salesmen'),
    approveMakeOrder: (data: { orderId: number | string, approvedBy?: string, notes?: string, override?: any, expectedUpdatedAt?: string | null, expectedVersion?: number | null }) => ipcRenderer.invoke('approve-make-order', data),
    setMakeOrderPrice: (data: { orderId: number | string, customPrice: number, updatedBy: string }) => ipcRenderer.invoke('set-make-order-price', data),
    markCustomizationPaid: (data: { orderId: number | string, updatedBy: string }) => ipcRenderer.invoke('mark-customization-paid', data),
    // Make — Dashboard
    makeGetDashboardStats: () => ipcRenderer.invoke('make-get-dashboard-stats'),

    // Make — Customized Product Catalog & Global Attributes
    makeGetCatalogProducts: (params?: any) => ipcRenderer.invoke('make-get-catalog-products', params),
    makeSearchProducts: (params?: { query?: string; category?: string; activeOnly?: boolean }) => ipcRenderer.invoke('make-search-products', params),
    makeSearchOrders: (params?: { query?: string; status?: string; limit?: number }) => ipcRenderer.invoke('make-search-orders', params),
    makeGetNextOrderNumber: () => ipcRenderer.invoke('make-get-next-order-number'),
    makeSaveCatalogProduct: (product: any) => ipcRenderer.invoke('make-save-catalog-product', product),
    makeDeleteCatalogProduct: (id: number | string) => ipcRenderer.invoke('make-delete-catalog-product', id),
    makeSaveSpec: (spec: any) => ipcRenderer.invoke('make-save-spec', spec),
    makeDeleteSpec: (id: number | string) => ipcRenderer.invoke('make-delete-spec', id),
    makeSaveSize: (size: any) => ipcRenderer.invoke('make-save-size', size),
    makeDeleteSize: (id: number | string) => ipcRenderer.invoke('make-delete-size', id),
    makeSaveColor: (color: any) => ipcRenderer.invoke('make-save-color', color),
    makeDeleteColor: (id: number | string) => ipcRenderer.invoke('make-delete-color', id),
    makeDeleteCategory: (id: number | string) => ipcRenderer.invoke('make-delete-category', id),
    makeGetGlobalAttributes: () => ipcRenderer.invoke('make-get-global-attributes'),
    makeSaveGlobalAttribute: (data: any) => ipcRenderer.invoke('make-save-global-attribute', data),
    makeAssignProductAttributes: (data: any) => ipcRenderer.invoke('make-assign-product-attributes', data),
    makeGetProductPurchaseHistory: (productId: number | string) => ipcRenderer.invoke('make-get-product-purchase-history', productId),

    // Make — Multi-Item Orders, Pricing & Versioning
    makeGetOrderItems: (orderId: number | string) => ipcRenderer.invoke('make-get-order-items', orderId),
    makeRemoveOrderItem: (data: { orderId: number; itemId: number }) => ipcRenderer.invoke('make-remove-order-item', data),
    makeUpdateOrderItemQuantity: (data: { orderId: number; itemId: number; quantity: number }) => ipcRenderer.invoke('make-update-order-item-quantity', data),
    makeDesignerSaveSpecsAndPricing: (data: any) => ipcRenderer.invoke('make-designer-save-specs-and-pricing', data),
    makeGetOrderVersions: (orderId: number | string) => ipcRenderer.invoke('make-get-order-versions', orderId),
    makeGetVersionDiff: (orderIdOrData: any, fromVersion?: number, toVersion?: number) => {
        const payload = (typeof orderIdOrData === 'object' && orderIdOrData !== null)
            ? orderIdOrData
            : { orderId: orderIdOrData, fromVersion, toVersion };
        return ipcRenderer.invoke('make-get-version-diff', payload);
    },
    makeUpdateProductionStage: (data: any) => ipcRenderer.invoke('make-update-production-stage', data),
    makeGetProductParts: (productId: number) => ipcRenderer.invoke('make-get-product-parts', productId),
    makeSaveProductParts: (data: any) => ipcRenderer.invoke('make-save-product-parts', data),
    makeDecideProductPartCost: (data: { productId: number; department: string; decision: 'approve' | 'reject'; notes?: string }) => ipcRenderer.invoke('make-decide-product-part-cost', data),
    makeGetOrderedProductParts: (filters?: any) => ipcRenderer.invoke('make-get-ordered-product-parts', filters || {}),
    makeUpdateOrderedPartStatus: (data: { id: number; production_status: string }) => ipcRenderer.invoke('make-update-ordered-part-status', data),
    makeExportPartsWorksheet: (data: { mode: 'metal' | 'wooden' | 'fabric' | 'consolidated'; action: 'pdf' | 'print'; partIds?: number[]; filters?: any }) => ipcRenderer.invoke('make-export-parts-worksheet', data),
    makeUploadPartDrawing: (data: { productId: number; department: 'metal' | 'wooden' | 'fabric' }) => ipcRenderer.invoke('make-upload-part-drawing', data),
    makeSearchCustomers: (query: string) => ipcRenderer.invoke('make-search-customers', query),
    makeGetCustomerDetails: (customerId: number | string) => ipcRenderer.invoke('make-get-customer-details', customerId),
    makeRequestProductionApproval: (data: { orderId: number | string; notes?: string }) => ipcRenderer.invoke('make-request-production-approval', data),
    makeDecideProductionApproval: (data: { orderId: number | string; decision: 'approved' | 'rejected'; notes?: string }) => ipcRenderer.invoke('make-decide-production-approval', data),
    makeRecordOrderPayment: (data: { orderId: number | string; amount: number; paymentMethod?: string; reference?: string; notes?: string; idempotency_key: string }) => ipcRenderer.invoke('make-record-order-payment', data),
    makeGetOrderPayments: (orderId: number | string) => ipcRenderer.invoke('make-get-order-payments', orderId),
    makeCreateCostingRequest: (data: any) => ipcRenderer.invoke('make-create-costing-request', data),
    onMakeUploadProgress: (callback: (progress: { operationId: string; fileName?: string; phase: string; uploadedBytes: number; totalBytes: number; percent: number }) => void) => {
        const handler = (_event: Electron.IpcRendererEvent, progress: any) => callback(progress);
        ipcRenderer.on('make-upload-progress', handler);
        return () => ipcRenderer.removeListener('make-upload-progress', handler);
    },
    makeGetCostingRequests: () => ipcRenderer.invoke('make-get-costing-requests'),
    makeUploadCostingRequestFile: (data: { requestId: number }) => ipcRenderer.invoke('make-upload-costing-request-file', data),
    makeUploadCostingRequestItemFile: (data: { requestId: number; itemId: number }) => ipcRenderer.invoke('make-upload-costing-request-item-file', data),
    makeRemoveCostingRequestAttachment: (data: { requestId: number; itemId?: number; fileRef: string; fieldName?: string }) => ipcRenderer.invoke('make-remove-costing-request-attachment', data),
    makePickCostingProductAsset: (data: { kind: 'image' | 'blueprint' | 'product_drawing'; requestId: number; itemId: number }) => ipcRenderer.invoke('make-pick-costing-product-asset', data),
    makeCompleteCostingRequestItem: (data: any) => ipcRenderer.invoke('make-complete-costing-request-item', data),
    makeDeleteCostingRequest: (data: { requestId: number }) => ipcRenderer.invoke('make-delete-costing-request', data),
    makeOrderFromCostingRequest: (payload: number | { requestId?: number; itemId?: number }) => ipcRenderer.invoke('make-order-from-costing-request', payload),
    // License — Cloud
    checkLicenseCloud: () => ipcRenderer.invoke('check-license-cloud'),
    activateLicenseCloud: (data: any) => ipcRenderer.invoke('activate-license-cloud', data),


    // Printing
    getPrinters: () => ipcRenderer.invoke('get-printers'),

    // System Audit Log
    getAuditLog: (params: any) => ipcRenderer.invoke('get-audit-log', params),

    // Bill Alter Approval
    stageBillAlteration: (data: any) => ipcRenderer.invoke('stage-bill-alteration', data),
    getPendingAlterations: () => ipcRenderer.invoke('get-pending-alterations'),
    approveAlteration: (data: any) => ipcRenderer.invoke('approve-alteration', data),
    rejectAlteration: (data: any) => ipcRenderer.invoke('reject-alteration', data),

    // Shipping
    addBillShipping: (data: any) => ipcRenderer.invoke('add-bill-shipping', data),
    getBillShipping: (billId: number) => ipcRenderer.invoke('get-bill-shipping', billId),
    getAllShipments: (params?: any) => ipcRenderer.invoke('get-all-shipments', params),
    getShipmentHistory: (shipmentId: number) => ipcRenderer.invoke('get-shipment-history', shipmentId),
    updateShipmentStatus: (data: any) => ipcRenderer.invoke('update-shipment-status', data),
    uploadPackagingImage: (data: any) => ipcRenderer.invoke('upload-packaging-image', data),

    // License Key
    getMachineId: () => ipcRenderer.invoke('get-machine-id'),
    checkLicense: () => ipcRenderer.invoke('check-license'),

    // Database Backup
    createDbBackup: () => ipcRenderer.invoke('create-db-backup'),
    listDbBackups: () => ipcRenderer.invoke('list-db-backups'),
    restoreDbBackup: (name: string) => ipcRenderer.invoke('restore-db-backup', name),

    // Database Monitoring
    getDbMonitoring: () => ipcRenderer.invoke('get-db-monitoring'),

    // ─── HRM MODULE ───
    hrmGetEmployees: () => ipcRenderer.invoke('hrm-get-employees'),
    hrmUpsertEmployee: (emp: any) => ipcRenderer.invoke('hrm-upsert-employee', emp),
    hrmDeleteEmployee: (id: number) => ipcRenderer.invoke('hrm-delete-employee', id),

    hrmGetAttendance: (data: any) => ipcRenderer.invoke('hrm-get-attendance', data),
    hrmMarkAttendance: (att: any) => ipcRenderer.invoke('hrm-mark-attendance', att),

    hrmGetLeaves: () => ipcRenderer.invoke('hrm-get-leaves'),
    hrmRequestLeave: (leave: any) => ipcRenderer.invoke('hrm-request-leave', leave),
    hrmUpdateLeaveStatus: (data: any) => ipcRenderer.invoke('hrm-update-leave-status', data),

    hrmGetPayroll: (data: any) => ipcRenderer.invoke('hrm-get-payroll', data),
    hrmGeneratePayroll: (pr: any) => ipcRenderer.invoke('hrm-generate-payroll', pr),
    hrmMarkPayrollPaid: (id: number) => ipcRenderer.invoke('hrm-mark-payroll-paid', id),

    hrmGetHolidays: () => ipcRenderer.invoke('hrm-get-holidays'),
    hrmUpsertHoliday: (data: any) => ipcRenderer.invoke('hrm-upsert-holiday', data),
    hrmDeleteHoliday: (id: number) => ipcRenderer.invoke('hrm-delete-holiday', id),

    // ─── CRM MODULE ───
    crmGetCustomers: () => ipcRenderer.invoke('crm-get-customers'),
    crmUpsertCustomer: (cust: any) => ipcRenderer.invoke('crm-upsert-customer', cust),
    crmGetTrackingLogs: (data: any) => ipcRenderer.invoke('crm-get-tracking-logs', data),
    crmAddTrackingLog: (log: any) => ipcRenderer.invoke('crm-add-tracking-log', log),

    // ─── QUOTATION MODULE ───
    createQuotation: (payload: any) => ipcRenderer.invoke('create-quotation', payload),
    updateQuotation: (payload: any) => ipcRenderer.invoke('update-quotation', payload),
    duplicateQuotation: (id: number) => ipcRenderer.invoke('duplicate-quotation', id),
    updateQuotationStatus: (payload: { id: number; status: string }) => ipcRenderer.invoke('update-quotation-status', payload),
    getQuotations: () => ipcRenderer.invoke('get-quotations'),
    getQuotation: (id: number) => ipcRenderer.invoke('get-quotation', id),
    quotationSearchCatalog: (query: string) => ipcRenderer.invoke('quotation-search-catalog', query),
    quotationExportPdf: (payload: { id?: number; quotation?: any }) => ipcRenderer.invoke('quotation-export-pdf', payload),
    deleteQuotation: (id: number) => ipcRenderer.invoke('delete-quotation', id),

    // ─── CUSTOMER LEDGER & EXCHANGES ───
    getCustomerLedgerList: (opts?: any) => ipcRenderer.invoke('get-customer-ledger-list', opts),
    getCustomerLedgerDetail: (id: number) => ipcRenderer.invoke('get-customer-ledger-detail', id),
    addCustomerPayment: (payment: any) => ipcRenderer.invoke('add-customer-payment', payment),
    addCustomerAddress: (address: any) => ipcRenderer.invoke('add-customer-address', address),
    
    createExchangeOrder: (exchange: any) => ipcRenderer.invoke('create-exchange-order', exchange),
    getExchangeOrders: () => ipcRenderer.invoke('get-exchange-orders'),
    getExchangeDetails: (id: number) => ipcRenderer.invoke('get-exchange-details', id),

    // ─── CACHE & PERFORMANCE ───
    /** Trigger post-login data preload. Called once after successful login. */
    preloadCache: () => ipcRenderer.invoke('preload-cache'),
    /** Subscribe to cache loading progress. Returns unsubscribe function. */
    onCacheProgress: (callback: (data: { step: string; progress: number; total: number }) => void) => {
        const handler = (_: any, data: any) => callback(data);
        ipcRenderer.on('cache-load-progress', handler);
        return () => ipcRenderer.removeListener('cache-load-progress', handler);
    },
    getCacheStats: () => ipcRenderer.invoke('get-cache-stats'),

    // ─── WRITE QUEUE ───
    /** Poll write queue stats (pending count). */
    getQueueStats: () => ipcRenderer.invoke('get-queue-stats'),
    onWriteQueueStatus: (callback: (data: { pending: number }) => void) => {
        const handler = (_: any, data: any) => callback(data);
        ipcRenderer.on('write-queue-status', handler);
        return () => ipcRenderer.removeListener('write-queue-status', handler);
    },
    onDataUpdated: (callback: (table: string) => void) => {
        const handler = (_: any, table: string) => callback(table);
        ipcRenderer.on('data-updated', handler);
        return () => ipcRenderer.removeListener('data-updated', handler);
    },

    // ─── AI MARKET ANALYSIS ───
    saveAiKey: (key: string) => ipcRenderer.invoke('save-ai-key', key),
    getAiKey: () => ipcRenderer.invoke('get-ai-key'),
    // CRUD for competitor URLs
    getCompetitorUrls: (productId: number) => ipcRenderer.invoke('get-competitor-urls', productId),
    addCompetitorUrl: (data: any) => ipcRenderer.invoke('add-competitor-url', data),
    deleteCompetitorUrl: (id: number) => ipcRenderer.invoke('delete-competitor-url', id),
    // Trigger Agent & History
    runAutoPriceScan: (productId: number) => ipcRenderer.invoke('run-auto-price-scan', productId),
    getMarketAnalysisHistory: (productId?: number) => ipcRenderer.invoke('get-market-analysis-history', productId),

    // ─── PAYMENT METHODS ───
    getPaymentMethods: () => ipcRenderer.invoke('get-payment-methods'),
    createPaymentMethod: (method: any) => ipcRenderer.invoke('create-payment-method', method),
    updatePaymentMethod: (method: any) => ipcRenderer.invoke('update-payment-method', method),
    deletePaymentMethod: (id: number) => ipcRenderer.invoke('delete-payment-method', id),
    verifyBillPayment: (data: any) => ipcRenderer.invoke('verify-bill-payment', data),

    // ─── POLICY ───
    getPolicy: () => ipcRenderer.invoke('get-policy'),
    savePolicy: (policy: any) => ipcRenderer.invoke('save-policy', policy),

    // ─── LICENSE GENERATOR (Superadmin only) ───
    generateLicenseKey: (data: { machineId: string; requestedBy: string }) => ipcRenderer.invoke('generate-license-key', data),

    // ─── WINDOW CONTROLS ───
    setTheme: (theme: string) => ipcRenderer.invoke('set-theme', theme),

    // ─── PURCHASE REQUISITIONS ───
    getPurchaseRequisitions: (filters?: any) => ipcRenderer.invoke('get-purchase-requisitions', filters),
    getPurchaseRequisitionById: (id: string) => ipcRenderer.invoke('get-purchase-requisition-by-id', id),
    getPurchaseRequisitionHistory: (requisitionId: string) => ipcRenderer.invoke('get-purchase-requisition-history', requisitionId),
    createPurchaseRequisition: (input: any) => ipcRenderer.invoke('create-purchase-requisition', input),
    updatePurchaseRequisition: (id: string, updates: any) => ipcRenderer.invoke('update-purchase-requisition', id, updates),
    approvePurchaseRequisition: (id: string, status: string, notes?: string, performedByName?: string) => ipcRenderer.invoke('approve-purchase-requisition', id, status, notes, performedByName),
    submitPurchaseEstimates: (id: string, quotes: any[], performedByName?: string) => ipcRenderer.invoke('submit-purchase-estimates', id, quotes, performedByName),
    getPurchaseRequisitionQuotes: (id: string) => ipcRenderer.invoke('get-purchase-requisition-quotes', id),
    getProductPurchaseHistory: (productId: number) => ipcRenderer.invoke('get-product-purchase-history', productId),
    auditReviewPurchaseRequisition: (id: string, status: string, notes?: string, performedByName?: string) => ipcRenderer.invoke('audit-review-purchase-requisition', id, status, notes, performedByName),
    directorReviewPurchaseRequisition: (id: string, status: string, notes?: string, performedByName?: string) => ipcRenderer.invoke('director-review-purchase-requisition', id, status, notes, performedByName),
    purchasePurchaseRequisition: (id: string, payload: any) => ipcRenderer.invoke('purchase-purchase-requisition', id, payload),
    receivePurchaseRequisition: (id: string, performedByName?: string) => ipcRenderer.invoke('receive-purchase-requisition', id, performedByName),
    completePurchaseRequisition: (id: string, performedByName?: string) => ipcRenderer.invoke('complete-purchase-requisition', id, performedByName),
    deletePurchaseRequisition: (id: string, performedByName?: string) => ipcRenderer.invoke('delete-purchase-requisition', id, performedByName),

    // ─── SUPPLIER SETTLEMENTS ───
    getSupplierSettlements: (supplierLedgerId?: number) => ipcRenderer.invoke('get-supplier-settlements', supplierLedgerId),
    createSupplierSettlement: (settlement: any) => ipcRenderer.invoke('create-supplier-settlement', settlement),
    getSupplierLedgerDetail: (id: number) => ipcRenderer.invoke('get-supplier-ledger-detail', id),

    // ─── ERROR & DIAGNOSTICS TELEMETRY ───
    reportClientError: (payload: any) => {
      try {
        const sanitized = JSON.parse(JSON.stringify(payload, (_key, val) => {
          if (typeof val === 'function' || val instanceof Event || (val && typeof val === 'object' && (val.nodeType || val.window === val))) {
            return undefined;
          }
          if (val instanceof Error) {
            return { message: val.message, stack: val.stack, name: val.name };
          }
          return val;
        }));
        return ipcRenderer.invoke('report-client-error', sanitized);
      } catch {
        const msg = String(payload?.error?.message || payload?.error || payload?.message || payload || '');
        return ipcRenderer.invoke('report-client-error', { error: { message: msg } });
      }
    },
    getTelemetryStatus: () => ipcRenderer.invoke('get-telemetry-status'),
    setTelemetryEnabled: (enabled: boolean) => ipcRenderer.invoke('set-telemetry-enabled', enabled),
    sendDiagnosticTest: () => ipcRenderer.invoke('send-diagnostic-test'),
    exportDiagnosticLog: () => ipcRenderer.invoke('export-diagnostic-log'),
    getAdminErrorReports: (params?: any) => ipcRenderer.invoke('get-admin-error-reports', params),
    pruneRemoteReports: (params?: any) => ipcRenderer.invoke('prune-remote-reports', params),

    // ─── MEDIA & IMAGE DIAGNOSTICS ───
    diagnoseImage: (rawSrc: string) => ipcRenderer.invoke('diagnose-image', rawSrc),
    resolveImageSrc: (imagePath: string) => ipcRenderer.invoke('resolve-image-src', imagePath),
    grantLocalMediaAccess: (filePath: string, ttlMs?: number) => ipcRenderer.invoke('grant-local-media-access', filePath, ttlMs),
    revokeLocalMediaAccess: (token: string) => ipcRenderer.invoke('revoke-local-media-access', token),

    // ─── NAS SMART CONNECTION MANAGER ───
    getNasConnectionStatus: () => ipcRenderer.invoke('get-nas-connection-status'),
    onNasConnectionStatusChanged: (callback: (status: any) => void) => {
        const handler = (_event: any, status: any) => callback(status);
        ipcRenderer.on('nas-status-changed', handler);
        return () => ipcRenderer.removeListener('nas-status-changed', handler);
    },

    // ─── WINDOWS NOTIFICATION SERVICE ───
    getNotificationSettings: () => ipcRenderer.invoke('get-notification-settings'),
    updateNotificationSettings: (settings: any) => ipcRenderer.invoke('update-notification-settings', settings),
    showWindowsNotification: (options: any) => ipcRenderer.invoke('show-windows-notification', options),

    // ─── WATCHDOG & STABILITY ───
    getStabilityDiagnostics: () => ipcRenderer.invoke('get-stability-diagnostics'),
    onWatchdogPing: (callback: () => void) => {
        const handler = () => callback();
        ipcRenderer.on('watchdog-ping', handler);
        return () => ipcRenderer.removeListener('watchdog-ping', handler);
    },
    sendWatchdogPong: () => {
        ipcRenderer.send('watchdog-pong');
    },

    // ─── SMART FAILOVER, DURABLE OUTBOX & 1GB QUOTA ───
    getOutboxStatus: () => ipcRenderer.invoke('get-outbox-status'),
    getDeadLetterOperations: () => ipcRenderer.invoke('get-dead-letter-operations'),
    replayDeadLetterOperation: (id: string) => ipcRenderer.invoke('replay-dead-letter-operation', id),
    replayAllDeadLetters: () => ipcRenderer.invoke('replay-all-dead-letters'),
    getSupabaseQuotaStatus: () => ipcRenderer.invoke('get-supabase-quota-status'),
    auditSupabaseQuota: () => ipcRenderer.invoke('audit-supabase-quota'),
    getConsolidatedHealth: () => ipcRenderer.invoke('get-consolidated-health'),
    getPendingUploads: () => ipcRenderer.invoke('get-pending-uploads'),
    retryStagedUpload: (id: string) => ipcRenderer.invoke('retry-staged-upload', id),

});
