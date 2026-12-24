export interface ElectronAPI {
    onAppActivity?: (callback: (activity: { pendingCount: number; label: string; startedAt: number | null }) => void) => () => void;
    // Groups
    getGroups: () => Promise<any[]>;
    createGroup: (group: any) => Promise<any>;
    deleteGroup: (id: number) => Promise<any>;

    // Ledgers
    getLedgers: () => Promise<any[]>;
    createLedger: (ledger: any) => Promise<any>;
    deleteLedger: (id: number) => Promise<any>;

    // Vouchers
    getVouchers: () => Promise<any[]>;
    createVoucher: (voucher: any) => Promise<any>;
    deleteVoucher: (id: number) => Promise<any>;

    // Voucher Types
    getVoucherTypes: () => Promise<any[]>;
    createVoucherType: (payload: any) => Promise<any>;
    updateVoucherType: (id: number, payload: any) => Promise<any>;
    deleteVoucherType: (id: number) => Promise<any>;

    // Units
    getUnits: () => Promise<any[]>;
    createUnit: (unit: any) => Promise<any>;
    deleteUnit: (id: number) => Promise<any>;

    // Stock Groups
    getStockGroups: () => Promise<any[]>;
    createStockGroup: (group: any) => Promise<any>;
    updateStockGroup: (id: number, group: any) => Promise<any>;
    deleteStockGroup: (id: number) => Promise<any>;

    // Stock Items
    getStockItems: () => Promise<any[]>;
    createStockItem: (item: any) => Promise<any>;
    deleteStockItem: (id: number) => Promise<any>;

    // Products
    getProducts: (opts?: { includeStashed?: boolean }) => Promise<any[]>;
    getProductLedgerDetail: (id: number) => Promise<any>;
    getProductRequisitionSummary: (productId: number, filters?: any) => Promise<any>;
    createProduct: (product: any) => Promise<any>;
    updateProduct: (product: any) => Promise<any>;
    deleteProduct: (id: number, performedByName?: string, userRole?: string) => Promise<any>;
    requestProductDeletion: (id: number, performedByName: string, notes: string) => Promise<any>;
    approveProductDeletion: (id: number, performedByName: string) => Promise<any>;
    rejectProductDeletion: (id: number) => Promise<any>;
    restoreProduct: (id: number) => Promise<any>;
    getProductModelRules: () => Promise<any[]>;
    saveProductModelRule: (rule: any) => Promise<any>;
    deleteProductModelRule: (id: number) => Promise<any>;
    getProductOrigins: () => Promise<any[]>;
    saveProductOrigin: (origin: any) => Promise<any>;
    deleteProductOrigin: (id: number) => Promise<any>;
    getProductAttributes: () => Promise<any[]>;
    saveProductAttribute: (attribute: any) => Promise<any>;
    deleteProductAttribute: (id: number) => Promise<any>;
    getDamagedGoods: () => Promise<any[]>;
    createDamagedGoods: (payload: any) => Promise<any>;
    updateDamagedGoodsStatus: (id: number, status: string, payload?: any) => Promise<any>;

    // Purchase Bills
    getPurchaseBills: () => Promise<any[]>;
    createPurchaseBill: (bill: any) => Promise<any>;
    deletePurchaseBill: (id: number) => Promise<any>;

    // Users
    getUsers: (opts?: any) => Promise<any[]>;
    createUser: (user: any) => Promise<any>;
    updateUser: (user: any) => Promise<any>;
    deleteUser: (id: number) => Promise<any>;
    authenticateUser: (creds: any) => Promise<any>;

    // User Groups
    getUserGroups: (opts?: any) => Promise<any[]>;
    createUserGroup: (group: any) => Promise<any>;
    updateUserGroup: (group: any) => Promise<any>;
    deleteUserGroup: (id: number) => Promise<any>;

    // Notifications
    getNotifications: (userId: number) => Promise<any[]>;
    sendNotification: (notification: any) => Promise<any>;
    markNotificationRead: (id: number) => Promise<any>;
    markAllNotificationsRead: (userId: number) => Promise<any>;
    deleteNotification: (id: number) => Promise<any>;
    clearAllNotifications: (userId: number) => Promise<any>;

    // Image Picker
    pickImage: () => Promise<string | null>;

    // Companies
    getCompanies: () => Promise<any[]>;
    createCompany: (company: any) => Promise<any>;

    // Dashboard
    getDashboardStats: () => Promise<any>;

    // Settings
    getSettings: () => Promise<any>;
    updateSettings: (settings: any) => Promise<any>;

    // Website (MySQL)
    websiteGetProducts: () => Promise<any[]>;
    websiteGetOrders: () => Promise<any[]>;
    websiteUpdateOrder: (order: any) => Promise<any>;
    websiteGetCategories: () => Promise<any[]>;
    websiteGetStats: () => Promise<any>;
    websiteGetDashboardData: () => Promise<any>;

    // Website Products
    websiteCreateProduct: (product: any) => Promise<any>;
    websiteUpdateProduct: (product: any) => Promise<any>;
    websiteDeleteProduct: (id: string) => Promise<any>;
    websiteDeleteProductsBulk: (ids: string[]) => Promise<any>;
    websiteUpdateProductStatusBulk: (ids: string[], isVisible: boolean) => Promise<any>;

    // Website Orders
    websiteCreateOrder: (order: any) => Promise<any>;
    websiteGetUsers: () => Promise<any[]>;

    // Reports
    reportTrialBalance: () => Promise<any>;
    reportBalanceSheet: () => Promise<any>;
    reportProfitAndLoss: () => Promise<any>;
    reportStockSummary: () => Promise<any>;
    reportDayBook: (params: any) => Promise<any>;

    // Billing / POS
    searchBillingCustomers: (query: string) => Promise<any[]>;
    createBillingCustomer: (customer: any) => Promise<any>;
    deleteBillingCustomer: (id: number) => Promise<any>;
    createBill: (bill: any) => Promise<any>;
    getBills: (opts?: any) => Promise<any[]>;
    getBillDetails: (id: number) => Promise<any>;
    updateBill: (bill: any) => Promise<any>;
    deleteBill: (data: any) => Promise<any>;
    getBillAudit: (billId: number) => Promise<any[]>;
    getCustomerBills: (customerId: number) => Promise<any[]>;
    changePassword: (data: any) => Promise<any>;

    // Customer Ledger & Payments
    getCustomerLedgerList: (opts?: any) => Promise<any[]>;
    getCustomerLedgerDetail: (id: number) => Promise<any>;
    addCustomerPayment: (payment: any) => Promise<any>;
    addCustomerAddress: (address: any) => Promise<any>;

    // Exchange Orders
    createExchangeOrder: (exchange: any) => Promise<any>;
    getExchangeOrders: () => Promise<any[]>;
    getExchangeDetails: (id: number) => Promise<any>;

    // Quotations
    createQuotation: (payload: any) => Promise<any>;
    updateQuotation: (payload: any) => Promise<any>;
    duplicateQuotation: (id: number) => Promise<any>;
    updateQuotationStatus: (payload: { id: number; status: string }) => Promise<any>;
    getQuotations: () => Promise<any[]>;
    getQuotation: (id: number) => Promise<any>;
    quotationSearchCatalog: (query: string) => Promise<any[]>;
    quotationExportPdf: (payload: { id?: number; quotation?: any }) => Promise<{ success: boolean; cancelled?: boolean; filePath?: string }>;
    deleteQuotation: (id: number) => Promise<any>;

    // Products (extended)
    getProduct: (id: number) => Promise<any>;
    getProductPriceHistory: () => Promise<any[]>;
    updateProduct: (product: any) => Promise<any>;
    searchProductsDetailed: (query: string) => Promise<any[]>;

    // Godowns / Warehouses
    getGodowns: () => Promise<any[]>;
    createGodown: (godown: any) => Promise<any>;
    updateGodown: (godown: any) => Promise<any>;
    deleteGodown: (id: number) => Promise<any>;

    // Bill Shipping
    addBillShipping: (data: any) => Promise<any>;
    getBillShipping: (billId: number) => Promise<any>;
    getAllShipments: (params?: any) => Promise<any[]>;
    getShipmentHistory: (shipmentId: number) => Promise<any[]>;
    updateShipmentStatus: (data: any) => Promise<any>;
    uploadPackagingImage: (data: any) => Promise<any>;

    // Bill Alter Approval
    stageBillAlteration: (data: any) => Promise<any>;
    getPendingAlterations: () => Promise<any[]>;
    approveAlteration: (data: any) => Promise<any>;
    rejectAlteration: (data: any) => Promise<any>;

    // Payment Methods
    getPaymentMethods: () => Promise<any[]>;
    createPaymentMethod: (method: any) => Promise<any>;
    updatePaymentMethod: (method: any) => Promise<any>;
    deletePaymentMethod: (id: number) => Promise<any>;
    verifyBillPayment: (data: any) => Promise<any>;

    // System Audit
    getAuditLog: (params: any) => Promise<any[]>;

    // Purchase Requisitions
    getPurchaseRequisitions: (filters?: any) => Promise<any[]>;
    getPurchaseRequisitionById: (id: string) => Promise<any>;
    getPurchaseRequisitionHistory: (requisitionId: string) => Promise<any[]>;
    createPurchaseRequisition: (input: any) => Promise<any>;
    updatePurchaseRequisition: (id: string, updates: any) => Promise<any>;
    approvePurchaseRequisition: (id: string, status: string, notes?: string, performedByName?: string) => Promise<any>;
    submitPurchaseEstimates: (id: string, quotes: any[], performedByName?: string) => Promise<any>;
    getPurchaseRequisitionQuotes: (id: string) => Promise<any[]>;
    getProductPurchaseHistory: (productId: number) => Promise<any[]>;
    auditReviewPurchaseRequisition: (id: string, status: string, notes?: string, performedByName?: string) => Promise<any>;
    directorReviewPurchaseRequisition: (id: string, status: string, notes?: string, performedByName?: string) => Promise<any>;
    purchasePurchaseRequisition: (id: string, payload: any) => Promise<any>;
    receivePurchaseRequisition: (id: string, performedByName?: string) => Promise<any>;
    completePurchaseRequisition: (id: string, performedByName?: string) => Promise<any>;
    deletePurchaseRequisition: (id: string, performedByName?: string) => Promise<any>;

    // Supplier Settlements
    getSupplierSettlements: (supplierLedgerId?: number) => Promise<any[]>;
    createSupplierSettlement: (settlement: any) => Promise<any>;

    // Session & Auth extras
    getActiveSessions: () => Promise<any[]>;
    kickUserSession: (userId: number) => Promise<any>;
    verifyAdminPassword: (data: any) => Promise<any>;

    // Permission Levels
    getPermissionLevels: () => Promise<any[]>;
    createPermissionLevel: (payload: any) => Promise<any>;
    updatePermissionLevel: (payload: any) => Promise<any>;
    deletePermissionLevel: (id: number) => Promise<any>;

    // HRM module
    hrmGetEmployees: () => Promise<any[]>;
    hrmUpsertEmployee: (emp: any) => Promise<any>;
    hrmDeleteEmployee: (id: number) => Promise<any>;
    hrmGetAttendance: (data: any) => Promise<any[]>;
    hrmMarkAttendance: (att: any) => Promise<any>;
    hrmGetLeaves: () => Promise<any[]>;
    hrmRequestLeave: (leave: any) => Promise<any>;
    hrmUpdateLeaveStatus: (data: any) => Promise<any>;
    hrmGetPayroll: (data: any) => Promise<any[]>;
    hrmGeneratePayroll: (pr: any) => Promise<any>;
    hrmMarkPayrollPaid: (id: number) => Promise<any>;
    hrmGetHolidays: () => Promise<any[]>;
    hrmUpsertHoliday: (data: any) => Promise<any>;
    hrmDeleteHoliday: (id: number) => Promise<any>;

    // CRM module
    crmGetCustomers: () => Promise<any[]>;
    crmUpsertCustomer: (cust: any) => Promise<any>;
    crmGetTrackingLogs: (data: any) => Promise<any[]>;
    crmAddTrackingLog: (log: any) => Promise<any>;
    getSalesmen: () => Promise<any[]>;

    // MAKE module
    getMakeOrders: () => Promise<any[]>;
    createMakeOrder: (order: any) => Promise<any>;
    updateMakeOrderStatus: (data: any) => Promise<any>;
    getMakeOrderUpdates: (orderId: number) => Promise<any[]>;
    deleteMakeOrder: (id: number | string) => Promise<any>;
    getMakeFurnitureNames: () => Promise<any[]>;
    makeUploadPdf: (data: any) => Promise<any>;
    makeGetPdfUrls: (orderId: number) => Promise<any[]>;
    makeDeletePdf: (data: any) => Promise<any>;
    makeDownloadPdf: (data: any) => Promise<any>;
    makeResolveAttachmentUrl?: (url: string) => Promise<{ path: string; name: string; url: string; isPending?: boolean }>;
    makeUploadItemPdf?: (data: { orderId: number; itemId: number; filePath?: string }) => Promise<any>;
    makeDeleteItemPdf?: (data: { itemId: number; storagePath: string }) => Promise<any>;
    makePickAndUploadDrawing?: (data: { orderId: number; itemId?: number }) => Promise<any>;
    makePickAndUploadStagePhoto?: (data: { orderId: number }) => Promise<any>;
    makeGetOrderParts: (orderId: number) => Promise<any[]>;
    makeUpsertPart: (part: any) => Promise<any>;
    makeDeletePart: (partId: number) => Promise<any>;
    makeAlterOrder: (data: any) => Promise<any>;
    makeGetAlterationLog: (orderId: number) => Promise<any[]>;
    approveMakeOrder: (data: any) => Promise<any>;
    setMakeOrderPrice: (data: { orderId: number, customPrice: number, updatedBy: string }) => Promise<any>;
    markCustomizationPaid: (data: { orderId: number, updatedBy: string }) => Promise<any>;
    makeGetDashboardStats: () => Promise<any>;

    // Internal Chat
    getChatMessages: (params: any) => Promise<any[]>;
    sendChatMessage: (msg: any) => Promise<any>;
    pickChatFile: () => Promise<any>;

    // Internal Email
    emailGetInbox: (userId: number) => Promise<any[]>;
    emailGetSent: (userId: number) => Promise<any[]>;
    emailSend: (data: any) => Promise<any>;
    emailMarkRead: (emailId: number) => Promise<any>;
    emailDelete: (data: any) => Promise<any>;

    // User Presence & Typing
    updateUserPresence: (userId: number) => Promise<any>;
    getOnlineUsers: () => Promise<number[]>;
    setTypingStatus: (params: any) => Promise<any>;
    getTypingStatus: (params: any) => Promise<number[]>;

    // Cache & Performance
    preloadCache: () => Promise<any>;
    onCacheProgress: (callback: (data: any) => void) => () => void;
    getCacheStats: () => Promise<any>;
    getQueueStats: () => Promise<any>;
    onWriteQueueStatus: (callback: (data: any) => void) => () => void;
    onDataUpdated: (callback: (table: string) => void) => () => void;

    // Network & Config
    getNetworkConfig: () => Promise<any>;
    saveNetworkConfig: (config: any) => Promise<any>;
    testServerConnection: (data: any) => Promise<any>;
    getLocalIp: () => Promise<string>;
    restartApp: () => Promise<void>;
    onRedirect: (callback: (path: string) => void) => () => void;
    saveSupabaseConfig: (config: any) => Promise<any>;
    getSupabaseConfig: () => Promise<any>;
    getPreloginConnectionStatus: () => Promise<{
        environment: string;
        activeNasUrl: string | null;
        connectionTier: string;
        isNasReachable: boolean;
        nasAuthorizationError: boolean;
        nasJwtStatus: string;
        nasJwtDetail: string;
        hasValidNasJwt: boolean;
        hasCfAccess: boolean;
        cfAccessClientIdConfigured: boolean;
        nasTunnelUrl: string;
        nasUrl: string;
        enrollmentServiceReachable?: boolean;
        enrollmentEnabled?: boolean;
        hasStoredEnrollment?: boolean;
        autoProvisioningReady?: boolean;
        canBootstrapConnection: boolean;
    }>;
    saveInitialWorkstationConfig: (config: {
        nasTunnelUrl?: string;
        nasTunnelStorageUrl?: string;
        nasUrl?: string;
        nasLocalUrl?: string;
        cfAccessClientId?: string;
        cfAccessClientSecret?: string;
        nasJwtToken?: string;
    }) => Promise<{ success: boolean; error?: string; status?: any }>;
    validateOperatorSession: () => Promise<{ valid: boolean; reason?: string; user?: any; expiresAt?: string | null }>;
    getDeviceId: () => Promise<string>;
    activateLicense: (key: string) => Promise<any>;

    // License
    getMachineId: () => Promise<string>;
    checkLicense: () => Promise<any>;
    checkLicenseCloud: () => Promise<any>;
    activateLicenseCloud: (data: any) => Promise<any>;

    // DB Backup & Monitoring
    createDbBackup: () => Promise<any>;
    listDbBackups: () => Promise<any[]>;
    restoreDbBackup: (name: string) => Promise<any>;
    getDbMonitoring: () => Promise<any>;

    // Database Health (Superadmin only)
    pingSupabase: () => Promise<any>;
    checkWebsiteStatus: () => Promise<{ checkedAt: string; sites: Array<{ id: string; label: string; url: string; status: 'online' | 'degraded' | 'offline'; statusCode: number | null; responseTimeMs: number }> }>;
    getSuperadminDatabaseStatus?: (opts?: { forceRefresh?: boolean }) => Promise<{
        checkedAt: string;
        overallState: 'healthy' | 'degraded' | 'unavailable';
        services: {
            database: { id: string; name: string; status: 'healthy' | 'degraded' | 'unavailable'; statusLabel: string; responseStatus: number | null; latencyMs: number; lastCheckedAt: string | null; lastSuccessfulCheckAt: string | null; diagnostic: string | null };
            storage: { id: string; name: string; status: 'healthy' | 'degraded' | 'unavailable'; statusLabel: string; responseStatus: number | null; latencyMs: number; lastCheckedAt: string | null; lastSuccessfulCheckAt: string | null; diagnostic: string | null };
            portal: { id: string; name: string; status: 'healthy' | 'degraded' | 'unavailable'; statusLabel: string; responseStatus: number | null; latencyMs: number; lastCheckedAt: string | null; lastSuccessfulCheckAt: string | null; diagnostic: string | null };
            website: { id: string; name: string; status: 'healthy' | 'degraded' | 'unavailable'; statusLabel: string; responseStatus: number | null; latencyMs: number; lastCheckedAt: string | null; lastSuccessfulCheckAt: string | null; diagnostic: string | null };
        };
        summary: {
            outboxPending: number;
            deadLetterCount: number;
            pendingUploads: number;
        };
    }>;

    // Printing & Printers
    getPrinters: () => Promise<any[]>;

    // WooCommerce
    importWooCommerceCSV: (csvFilePath: string) => Promise<any>;
    syncProductsToWebsite: () => Promise<any>;

    // Policy
    getPolicy: () => Promise<any>;
    savePolicy: (policy: any) => Promise<any>;

    // --- PHASE 2: Website Expansion ---

    // Categories
    websiteCreateCategory: (cat: any) => Promise<any>;
    websiteUpdateCategory: (cat: any) => Promise<any>;
    websiteDeleteCategory: (id: string) => Promise<any>;

    // Projects
    websiteGetProjects: () => Promise<any[]>;
    websiteCreateProject: (p: any) => Promise<any>;
    websiteUpdateProject: (p: any) => Promise<any>;
    websiteDeleteProject: (id: string) => Promise<any>;

    // Pages
    websiteGetPages: () => Promise<any[]>;
    websiteCreatePage: (p: any) => Promise<any>;
    websiteUpdatePage: (p: any) => Promise<any>;
    websiteDeletePage: (id: string) => Promise<any>;

    // Media
    websiteGetMedia: () => Promise<any[]>;

    // Shipping (Website)
    websiteGetShippingAreas: () => Promise<any[]>;
    websiteCreateShippingArea: (a: any) => Promise<any>;
    websiteDeleteShippingArea: (id: string) => Promise<any>;
    websiteGetShippingMethods: () => Promise<any[]>;
    websiteCreateShippingMethod: (m: any) => Promise<any>;
    websiteUpdateShippingMethod: (m: any) => Promise<any>;
    websiteDeleteShippingMethod: (id: string) => Promise<any>;

    // Newsletter
    websiteGetNewsletters: () => Promise<any[]>;

    // Config
    websiteGetConfig: () => Promise<any>;
    websiteUpdateConfig: (config: any) => Promise<any>;

    // Auto-Update
    checkForUpdate: () => Promise<any>;
    downloadUpdate: () => Promise<any>;
    openUpdateReleasePage: (url?: string) => Promise<{ opened: boolean; url: string; error?: string }>;
    installUpdate: () => Promise<any>;
    getAppVersion: () => Promise<string>;
    getRuntimeEnvironment: () => Promise<'development' | 'staging' | 'production'>;
    onUpdateStatus: (callback: (data: any) => void) => () => void;

    // AI Market Analysis
    saveAiKey: (key: string) => Promise<any>;
    getAiKey: () => Promise<string>;
    getCompetitorUrls: (productId: number) => Promise<any[]>;
    addCompetitorUrl: (data: any) => Promise<any>;
    deleteCompetitorUrl: (id: number) => Promise<any>;
    runAutoPriceScan: (productId: number) => Promise<any>;
    getMarketAnalysisHistory: (productId?: number) => Promise<any[]>;

    // MAKE Module
    getMakeOrders: () => Promise<any[]>;
    createMakeOrder: (order: any) => Promise<any>;
    updateMakeOrderStatus: (data: any) => Promise<any>;
    getMakeOrderUpdates: (orderId: number | string) => Promise<any[]>;
    deleteMakeOrder: (id: number | string) => Promise<any>;
    makeDeleteOrder: (orderId: number | string) => Promise<any>;
    getMakeFurnitureNames: () => Promise<string[]>;
    makeUploadPdf: (data: any) => Promise<any>;
    makeGetPdfUrls: (orderId: number | string) => Promise<any[]>;
    makeDeletePdf: (data: any) => Promise<any>;
    makeDownloadPdf: (data: any) => Promise<any>;
    makeResolveAttachmentUrl?: (url: string) => Promise<{ path: string; name: string; url: string; isPending?: boolean }>;
    makeUploadItemPdf?: (data: { orderId: number | string; itemId: number | string; filePath?: string }) => Promise<any>;
    makeDeleteItemPdf?: (data: { itemId: number | string; storagePath: string }) => Promise<any>;
    makePickAndUploadDrawing?: (data: { orderId: number | string; itemId?: number | string }) => Promise<any>;
    makePickAndUploadStagePhoto?: (data: { orderId: number | string }) => Promise<any>;
    makePickAndUploadInvoiceAttachment?: (data?: { orderId?: number | string }) => Promise<any>;
    makePickAndUploadBlueprint?: (data?: { productId?: number | string }) => Promise<any>;
    makePickAndUploadProductDrawing?: (data?: { productId?: number | string }) => Promise<any>;
    makeUploadInvoiceAttachmentBuffer?: (data: { fileName: string; fileBase64: string; attachmentType?: 'cad' | 'invoice_attachment'; orderId?: number | string; itemId?: number | string }) => Promise<any>;
    makeAssociateOrderAttachment?: (data: { uploadId: string; orderId: number | string; itemId: number | string; fileRef: string }) => Promise<any>;
    makeGetOrderParts: (orderId: number | string) => Promise<any[]>;
    makeUpsertPart: (part: any) => Promise<any>;
    makeDeletePart: (partId: number | string) => Promise<any>;
    makeAlterOrder: (data: any) => Promise<any>;
    makeGetAlterationLog: (orderId: number | string) => Promise<any[]>;
    getSalesmen: () => Promise<any[]>;
    approveMakeOrder: (data: { orderId: number | string, approvedBy?: string, notes?: string, override?: any }) => Promise<any>;
    setMakeOrderPrice: (data: { orderId: number | string, customPrice: number, updatedBy: string }) => Promise<any>;
    markCustomizationPaid: (data: { orderId: number | string, updatedBy: string }) => Promise<any>;
    makeGetDashboardStats: () => Promise<any>;

    // Make Catalog & Versioning & Global Attributes
    makeGetCatalogProducts: (params?: any) => Promise<any[]>;
    makeSearchProducts?: (params?: { query?: string; category?: string; activeOnly?: boolean }) => Promise<any[]>;
    makeSearchOrders?: (params?: { query?: string; status?: string; limit?: number }) => Promise<any[]>;
    makeGetNextOrderNumber?: () => Promise<string>;
    makeSaveCatalogProduct: (product: any) => Promise<any>;
    makeDeleteCatalogProduct: (id: number | string) => Promise<any>;
    makeSaveSpec: (spec: any) => Promise<any>;
    makeDeleteSpec: (id: number | string) => Promise<any>;
    makeSaveSize: (size: any) => Promise<any>;
    makeDeleteSize: (id: number | string) => Promise<any>;
    makeSaveColor: (color: any) => Promise<any>;
    makeDeleteColor: (id: number | string) => Promise<any>;
    makeDeleteCategory: (id: number | string) => Promise<any>;
    makeGetGlobalAttributes?: () => Promise<{ categories: any[]; specs: any[]; sizes: any[]; colors: any[] }>;
    makeSaveGlobalAttribute?: (data: any) => Promise<any>;
    makeAssignProductAttributes?: (data: { productId: number | string; specIds?: (number | string)[]; sizeIds?: (number | string)[]; colorIds?: (number | string)[] }) => Promise<any>;
    makeGetProductPurchaseHistory?: (productId: number | string) => Promise<any>;
    makeGetOrderItems: (orderId: number | string) => Promise<any[]>;
    makeRemoveOrderItem?: (data: { orderId: number; itemId: number }) => Promise<{ success: boolean; error?: string }>;
    makeUpdateOrderItemQuantity?: (data: { orderId: number; itemId: number; quantity: number }) => Promise<{ success: boolean; error?: string }>;
    makeDesignerSaveSpecsAndPricing: (data: any) => Promise<any>;
    makeGetOrderVersions: (orderId: number | string) => Promise<any[]>;
    makeGetVersionDiff: (orderIdOrData: any, fromVersion?: number, toVersion?: number) => Promise<any>;
    makeUpdateProductionStage: (data: any) => Promise<any>;
    makeSearchCustomers?: (query: string) => Promise<{ success: boolean; customers: any[]; error?: string }>;
    makeGetCustomerDetails?: (customerId: number | string) => Promise<{ success: boolean; customer?: any; error?: string }>;
    makeRequestProductionApproval?: (data: { orderId: number | string; notes?: string }) => Promise<{ success: boolean; error?: string; message?: string }>;
    makeDecideProductionApproval?: (data: { orderId: number | string; decision: 'approved' | 'rejected'; notes?: string }) => Promise<{ success: boolean; decision?: 'approved' | 'rejected'; error?: string; message?: string }>;
    makeRecordOrderPayment?: (data: { orderId: number | string; amount: number; paymentMethod?: string; reference?: string; notes?: string; idempotency_key: string }) => Promise<{ success: boolean; error?: string; moneyReceived?: number; amountDue?: number; paymentStatus?: string; productionHold?: boolean }>;
    makeGetOrderPayments?: (orderId: number | string) => Promise<{ success: boolean; payments: any[]; error?: string }>;
    makeCreateCostingRequest?: (data: any) => Promise<any>;
    onMakeUploadProgress?: (callback: (progress: { operationId: string; fileName?: string; phase: string; uploadedBytes: number; totalBytes: number; percent: number }) => void) => () => void;
    makeGetCostingRequests?: () => Promise<any>;
    makeUploadCostingRequestFile?: (data: { requestId: number }) => Promise<any>;
    makeUploadCostingRequestItemFile?: (data: { requestId: number; itemId: number }) => Promise<any>;
    makeRemoveCostingRequestAttachment?: (data: { requestId: number; itemId?: number; fileRef: string; fieldName?: string }) => Promise<any>;
    makePickCostingProductAsset?: (data: { kind: 'image' | 'blueprint' | 'product_drawing'; requestId: number; itemId: number }) => Promise<any>;
    makeCompleteCostingRequestItem?: (data: any) => Promise<any>;
    makeDeleteCostingRequest?: (data: { requestId: number }) => Promise<any>;
    makeOrderFromCostingRequest?: (payload: number | { requestId?: number; itemId?: number }) => Promise<any>;

    // Window Controls
    setTheme: (theme: string) => Promise<void>;

    // Media & Image Diagnostics
    diagnoseImage?: (rawSrc: string) => Promise<any>;
    resolveImageSrc?: (imagePath: string) => Promise<string>;
    grantLocalMediaAccess?: (filePath: string, ttlMs?: number) => Promise<{ success: boolean; src?: string; token?: string; error?: string }>;
    revokeLocalMediaAccess?: (token: string) => Promise<{ success: boolean; error?: string }>;

    // NAS Smart Connection Manager
    getNasConnectionStatus?: () => Promise<{ status: 'Connected' | 'Reconnecting' | 'Degraded' | 'Offline'; lastSync: number; isNasOnline: boolean }>;
    onNasConnectionStatusChanged?: (callback: (status: { status: 'Connected' | 'Reconnecting' | 'Degraded' | 'Offline'; lastSync: number; isNasOnline: boolean }) => void) => () => void;

    // Windows Notification Service
    getNotificationSettings?: () => Promise<{ enabled: boolean; orderNotifications: boolean; updateNotifications: boolean; systemNotifications: boolean; connectionNotifications: boolean }>;
    updateNotificationSettings?: (settings: any) => Promise<{ success: boolean; error?: string }>;
    showWindowsNotification?: (options: { title: string; body: string; category?: string; actionRoute?: string; dedupKey?: string }) => Promise<boolean>;

    // Watchdog & Stability
    getStabilityDiagnostics?: () => Promise<any[]>;
    onWatchdogPing?: (callback: () => void) => () => void;
    sendWatchdogPong?: () => void;
}

declare global {
    interface Window {
        electron: ElectronAPI;
    }
}
