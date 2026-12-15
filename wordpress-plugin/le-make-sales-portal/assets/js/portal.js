/**
 * LE-SOFT MAKE — Sales & Furniture Design Portal Single Page Application (SPA)
 * High-performance, reactive frontend for product catalog ordering, tracking, custom sizing,
 * purchase history analytics, and version-tracked approvals.
 */

(function () {
  'use strict';

  // Resilient configuration bootstrap: handles direct injection, delayed injection, or cache defaults
  function getConfig() {
    const cfg = window.LE_MAKE_CONFIG || {};
    const origin = window.location.origin;
    return {
      apiUrl: cfg.apiUrl || (origin + '/wp-json/le-make/v1/'),
      nonce: cfg.nonce || '',
      isLoggedIn: Boolean(cfg.isLoggedIn),
      user: cfg.user || null,
      loginUrl: cfg.loginUrl || (origin + '/wp-login.php?redirect_to=' + encodeURIComponent(window.location.href)),
      version: cfg.version || '1.2.0'
    };
  }

  const initialConfig = getConfig();
  let apiUrl = initialConfig.apiUrl;

  // ─── Sequential Production Stages Pipeline ─────────────────────────────────
  const PRODUCTION_STAGES = [
    'Work in process',
    'Production On Going',
    'Primary QC',
    'Color Ongoing (oven)',
    'QC Final',
    'Packaging',
    'Ready to Ship',
    'Delivered'
  ];

  // ─── Working Days Calculator (Friday = Weekend) ────────────────────────────
  function calculateWorkingDaysDate(startDate, workingDays) {
    const d = new Date(startDate);
    let added = 0;
    while (added < workingDays) {
      d.setDate(d.getDate() + 1);
      // Skip Friday (getDay() === 5)
      if (d.getDay() !== 5) {
        added++;
      }
    }
    return d;
  }

  function formatDateYMD(d) {
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  // ─── Comprehensive Multi-Word Product Search Helper ───────────────────────
  function matchProductSearch(p, searchString) {
    if (!searchString || !searchString.trim()) return true;
    const tokens = searchString.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!tokens.length) return true;

    const parts = [
      p.product_name || '',
      p.product_code || '',
      p.category || '',
      p.category_rel?.name || '',
      p.category_rel?.code || '',
      p.description || ''
    ];

    if (Array.isArray(p.specifications)) {
      p.specifications.forEach(sp => {
        parts.push(sp.spec_name || '', sp.spec_code || '', sp.spec_details || '', sp.material || '', sp.finish || '');
      });
    }

    if (Array.isArray(p.sizes)) {
      p.sizes.forEach(sz => {
        parts.push(sz.size_label || '', String(sz.length || ''), String(sz.width || ''), String(sz.height || ''), sz.unit || '');
        if (sz.length && sz.width) {
          parts.push(`${sz.length}x${sz.width}`, `${sz.length} x ${sz.width}`);
        }
      });
    }

    if (Array.isArray(p.colors)) {
      p.colors.forEach(cl => {
        parts.push(cl.color_name || '', cl.color_code || '', cl.finish || '');
      });
    }

    const haystack = parts.join(' ').toLowerCase();
    return tokens.every(token => haystack.includes(token));
  }

  // ─── State Management ──────────────────────────────────────────────────────
  const state = {
    isLoggedIn: Boolean(initialConfig.isLoggedIn),
    user: initialConfig.user || null,
    currentNonce: initialConfig.nonce || '',
    loginForm: {
      username: '',
      password: '',
      remember: true,
      error: '',
      loading: false
    },

    currentTab: 'dashboard', // 'dashboard' | 'catalog' | 'create_order' | 'track_orders' | 'requestion'
    stats: { total: 0, pending_pricing: 0, action_required: 0, in_production: 0, delivered: 0 },
    products: [],
    orders: [],
    costingRequests: [],
    costingSearch: '',
    costingForm: { customer_name: '', customer_phone: '', remarks: '', file_urls: [], items: [{ item_name: '', quantity: 1, remarks: '', file_urls: [] }] },
    pricingForms: {},
    statusFilter: 'All',
    catalogSearch: '',
    loading: false, // Start false so portal mounts immediately without getting stuck in skeleton
    nasOnline: true,
    activeTier: 'cloudflare_tunnel',
    offlineSyncPendingCount: 0,
    orderAttachment: null,
    orderAttachments: [],
    uploadingOrderAttachment: false,
    moneyReceived: '',

    // Line Item Discount State
    itemDiscountType: 'percent', // 'percent' | 'amount'
    itemDiscountValue: '',

    // Financial & Production Hold Modals
    paymentModalOrder: null,
    paymentAmount: '',
    paymentMethod: 'CASH',
    paymentRef: '',
    paymentNotes: '',
    submittingPayment: false,
    paymentError: '',

    approvalRequestModalOrder: null,
    approvalRequestNotes: '',
    submittingApprovalRequest: false,
    approvalRequestError: '',

    approvalDecisionModalOrder: null,
    approvalDecisionType: 'approved',
    approvalDecisionNotes: '',
    submittingApprovalDecision: false,
    approvalDecisionError: '',

    viewPaymentsModalOrder: null,
    orderPayments: [],
    loadingPayments: false,

    // Order Builder Form
    customer: {
      referenceBillNo: '',
      targetDeliveryDays: '',
      name: '',
      phone: '',
      email: '',
      address: '',
      landmark: '',
      receiverName: '',
      receiverPhone: '',
      instructions: '',
      priority: 'Normal',
      targetDeliveryDate: '',
      requestedDeliveryDate: ''
    },
    cart: [],
    selectedProduct: null,
    selectedSpec: null,
    selectedSize: null,
    selectedColor: null,
    itemCostPrice: '',
    itemSalePrice: '',
    itemQty: 1,
    itemNotes: '',

    // Custom Size state for Catalog items
    isCustomSize: false,
    customShape: 'rect', // 'rect' | 'round'
    customLength: '',
    customWidth: '',
    customHeight: '',
    customDiameter: '',
    customUnit: 'mm',

    // Manual/Custom non-catalog item mode
    isCustomItemMode: false,
    customItemName: '',
    customItemSpec: '',

    // Custom Spec & Custom Color state
    isCustomSpec: false,
    customSpecName: '',
    isCustomColor: false,
    customColorName: '',

    // Item Attachment (Technical Drawing / Sketch / Photo for configured item)
    itemAttachedFile: null,
    itemUploadingFile: false,

    // Order-level Attachment in Track Orders (Admin, Designer, Salesman)
    activeOrderAttachId: null,
    orderAttachForm: {
      fileUrl: '',
      fileName: '',
      note: '',
      previewUrl: '',
      uploading: false,
      saving: false,
      error: ''
    },

    // Active Version Diff Modal
    activeDiffOrder: null,
    diffData: null,
    diffLoading: false,
    diffModalOpen: false,

    // Product Purchase History Modal
    historyModalProduct: null,
    historyData: null,
    historyLoading: false,
    historyModalOpen: false,

    // In-Portal & Push Notifications
    notifications: [],
    unreadNotifsCount: 0,
    notifDrawerOpen: false,
    toasts: [],
    lastSeenNotifId: 0,

    // Factory Manager Production Stage Updates
    activeStageUpdateOrder: null,
    stageUpdateForm: {
      stage: 'Work in process',
      note: '',
      photoUrl: '',
      previewUrl: '',
      uploading: false,
      saving: false,
      error: ''
    }
  };

  // ─── API Helper ────────────────────────────────────────────────────────────
  async function api(endpoint, method = 'GET', body = null) {
    const headers = {
      'Content-Type': 'application/json',
      'Accept': 'application/json'
    };
    if (state.currentNonce) {
      headers['X-WP-Nonce'] = state.currentNonce;
    }

    const options = { 
      method, 
      headers,
      credentials: 'same-origin' // Ensures WordPress cookies are sent with all requests
    };
    if (body) {
      options.body = JSON.stringify(body);
    }

    const res = await fetch(apiUrl + endpoint, options);
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Network response was not ok' }));
      throw new Error(err.error || err.message || `API error: ${res.status}`);
    }
    return res.json();
  }

  // ─── Data Fetching ─────────────────────────────────────────────────────────
  async function fetchData() {
    if (!state.isLoggedIn) {
      state.loading = false;
      render();
      return;
    }

    try {
      const isSuper = Boolean(state.user?.isSuperadmin);
      const [sysStatus, statsData, productsData, ordersData, notifsData, costingData] = await Promise.all([
        isSuper ? api('system-status').catch(() => null) : Promise.resolve(null),
        api('stats').catch(e => { console.warn('[LE-MAKE] Stats API notice:', e.message); return null; }),
        api('products' + (state.catalogSearch ? `?search=${encodeURIComponent(state.catalogSearch)}` : '')).catch(e => { console.warn('[LE-MAKE] Products API notice:', e.message); return []; }),
        api('orders').catch(e => { console.warn('[LE-MAKE] Orders API notice:', e.message); return []; }),
        api('notifications').catch(e => { console.warn('[LE-MAKE] Notifications API notice:', e.message); return null; }),
        state.user?.canReadCostingRequests ? api('costing-requests').catch(e => { console.warn('[LE-MAKE] Costing requests API notice:', e.message); return []; }) : Promise.resolve([])
      ]);

      if (isSuper && sysStatus) {
        state.nasOnline = sysStatus.nas_online ?? true;
        state.activeTier = sysStatus.active_tier ?? 'cloudflare_tunnel';
        state.offlineSyncPendingCount = sysStatus.pending_sync_count ?? 0;
      }

      state.stats = statsData || state.stats;
      state.products = Array.isArray(productsData) ? productsData : (productsData?.products || []);
      state.orders = Array.isArray(ordersData) ? ordersData : (ordersData?.orders || []);
      state.costingRequests = Array.isArray(costingData) ? costingData : [];
      
      if (notifsData && Array.isArray(notifsData.notifications)) {
        processNotifications(notifsData.notifications, notifsData.unread_count);
      }

      state.loading = false;
      render();
    } catch (err) {
      console.error('[LE-MAKE] Failed to fetch data:', err);
      state.loading = false;
      render();
    }
  }

  // ─── Authentication Handlers ───────────────────────────────────────────────
  async function handleLoginSubmit(e) {
    if (e) e.preventDefault();
    const { username, password, remember } = state.loginForm;

    if (!username.trim() || !password) {
      state.loginForm.error = 'Please enter both username and password.';
      render();
      return;
    }

    state.loginForm.loading = true;
    state.loginForm.error = '';
    render();

    try {
      const res = await api('auth/login', 'POST', {
        username: username.trim(),
        password: password,
        remember: remember
      });

      if (res && res.isLoggedIn) {
        state.isLoggedIn = true;
        state.user = res.user;
        state.currentNonce = res.nonce || state.currentNonce;
        state.loginForm.loading = false;
        state.loginForm.password = '';
        state.loading = true;
        render();
        await fetchData();
      } else {
        throw new Error(res.error || 'Authentication failed');
      }
    } catch (err) {
      state.loginForm.loading = false;
      const msg = String(err?.message || '');
      state.loginForm.error = /truenas|postgres|postgrest|supabase|cloudflare|jwt|rpc|database/i.test(msg)
        ? 'Unable to sign in right now. Please try again later or contact your administrator.'
        : (msg || 'Invalid username or password.');
      render();
    }
  }

  async function handleLogout() {
    if (!confirm('Are you sure you want to log out of the LE-SOFT MAKE portal?')) {
      return;
    }

    try {
      const res = await api('auth/logout', 'POST');
      if (res && res.nonce) {
        state.currentNonce = res.nonce;
      }
    } catch (err) {
      console.warn('Logout API notice:', err);
    }

    state.isLoggedIn = false;
    state.user = null;
    state.cart = [];
    state.orders = [];
    state.stats = { total: 0, pending_pricing: 0, action_required: 0, in_production: 0, delivered: 0 };
    state.currentTab = 'dashboard';
    state.loginForm.password = '';
    state.loginForm.error = '';
    render();
  }

  // ─── Actions & Handlers ────────────────────────────────────────────────────
  function setTab(tab) {
    state.currentTab = tab;
    if (tab === 'requestion' && state.isLoggedIn) fetchCostingRequests();
    render();
  }

  async function fetchCostingRequests() {
    if (!state.user?.canReadCostingRequests) return;
    const search = state.costingSearch ? `?search=${encodeURIComponent(state.costingSearch)}` : '';
    try { const rows = await api('costing-requests' + search); state.costingRequests = Array.isArray(rows) ? rows : []; render(); }
    catch (error) { console.warn('[LE-MAKE] Costing request load failed:', error.message); }
  }

  async function uploadCostingFiles(fileList, target, itemIndex = null, kind = 'file_urls') {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    if (target !== 'price') {
      const current = target === 'request' ? state.costingForm[kind] : state.costingForm.items[itemIndex][kind];
      if ((current || []).length + files.length > 20) { alert('You can attach up to 20 files in each request or product file section.'); return; }
    }
    if (files.some(file => file.size > 50 * 1024 * 1024)) { alert('Each reference file must be 50 MB or smaller.'); return; }
    try {
      for (const selectedFile of files) {
        let file = selectedFile;
        if (target === 'price' && kind === 'product_drawing_url' && file.type === 'application/pdf') {
          if (typeof window.LEMakePdfWatermark !== 'function') throw new Error('The PDF watermark processor did not load. Refresh the page and retry.');
          file = await window.LEMakePdfWatermark(file);
        }
        const form = new FormData(); form.append('file', file, file.name);
        const headers = state.currentNonce ? { 'X-WP-Nonce': state.currentNonce } : {};
        const res = await fetch(apiUrl + 'upload-attachment', { method: 'POST', headers, credentials: 'same-origin', body: form });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Upload failed');
        if (target === 'request') state.costingForm[kind].push(data.url);
        else if (target === 'item') state.costingForm.items[itemIndex][kind].push(data.url);
        else { state.pricingForms[itemIndex] = state.pricingForms[itemIndex] || {}; state.pricingForms[itemIndex][kind] = data.url; }
      }
      render();
    } catch (error) { alert('Reference file upload failed: ' + error.message); }
  }

  function setPricing(itemId, key, value) {
    state.pricingForms[itemId] = state.pricingForms[itemId] || {};
    state.pricingForms[itemId][key] = value;
  }

  async function submitCostingRequest(event) {
    event.preventDefault();
    const form = state.costingForm;
    if (!form.items.length || form.items.some(item => !item.item_name.trim() || Number(item.quantity) <= 0)) { alert('Enter an item name and positive quantity for every row.'); return; }
    try {
      await api('costing-requests', 'POST', form);
      state.costingForm = { customer_name: '', customer_phone: '', remarks: '', file_urls: [], items: [{ item_name: '', quantity: 1, remarks: '', file_urls: [] }] };
      await fetchCostingRequests(); alert('Costing request submitted.');
    } catch (error) { alert('Could not submit request: ' + error.message); }
  }

  async function saveCostingPrice(requestId, itemId) {
    try { await api(`costing-requests/${requestId}/items/${itemId}/price`, 'POST', state.pricingForms[itemId] || {}); await fetchData(); alert('Price saved and catalog product created.'); }
    catch (error) { alert('Could not save pricing: ' + error.message); }
  }

  async function deleteCostingRequest(id) {
    if (!confirm('Delete this costing request?')) return;
    try { await api(`costing-requests/${id}`, 'DELETE'); await fetchCostingRequests(); }
    catch (error) { alert('Could not delete request: ' + error.message); }
  }

  function beginCostingOrder(request, item) {
    const product = state.products.find(row => Number(row.id) === Number(item.product_id));
    if (!product) { alert('The linked catalog product is not loaded. Refresh and try again.'); return; }
    state.customer = { ...state.customer, name: request.customer_name || '', phone: request.customer_phone || '', referenceBillNo: `REQ-${request.request_number || request.id}`, targetDeliveryDays: '15', targetDeliveryDate: formatDateYMD(calculateWorkingDaysDate(new Date(), 15)) };
    state.cart = [{ _id: `req-${item.id}`, product_id: product.id, product_code: product.product_code, product_name: product.product_name || item.product_name || item.item_name, spec_id: null, spec_name: '', spec_details: '', size_id: null, dimensions_text: 'As specified in costing request', is_customized: true, custom_dimensions: 'As specified in costing request', color_id: null, color_name: '', color_code: null, unit_sale_price: Number(item.sale_price || product.selling_price || 0), quantity: Number(item.quantity || 1), item_cost_price: Number(product.purchase_price || 0), item_sale_price: Number(item.sale_price || product.selling_price || 0), notes: item.remarks || request.remarks || '' }];
    setTab('create_order');
  }

  function handleProductCardClick(productId) {
    const prod = state.products.find(p => p.id === productId) || null;
    state.selectedProduct = prod;
    state.selectedSpec = prod?.specifications?.[0] || null;
    state.selectedSize = (prod?.sizes && prod.sizes.length > 0) ? prod.sizes[0] : (state.selectedSpec?.sizes?.[0] || null);
    state.selectedColor = (prod?.colors && prod.colors.length > 0) ? prod.colors[0] : (state.selectedSpec?.colors?.[0] || null);
    
    // Reset custom size fields
    state.isCustomSize = false;
    state.customLength = '';
    state.customWidth = '';
    state.customHeight = '';
    state.customDiameter = '';
    
    if (prod) {
      state.itemCostPrice = prod.purchase_price || '';
      state.itemSalePrice = prod.selling_price || prod.mrp || '';
    } else {
      state.itemCostPrice = '';
      state.itemSalePrice = '';
    }
    state.itemDiscountType = 'percent';
    state.itemDiscountValue = '';

    render();
  }

  function handleSpecChange(specId) {
    if (!state.selectedProduct) return;
    const spec = (state.selectedProduct.specifications || []).find(s => s.id === specId) || null;
    state.selectedSpec = spec;
    if (!state.selectedProduct.sizes || state.selectedProduct.sizes.length === 0) {
      state.selectedSize = spec?.sizes?.[0] || null;
    }
    if (!state.selectedProduct.colors || state.selectedProduct.colors.length === 0) {
      state.selectedColor = spec?.colors?.[0] || null;
    }
    render();
  }

  function handleAddToCart() {
    const costP = state.itemCostPrice !== '' ? Math.max(0, Number(state.itemCostPrice) || 0) : 0;
    const saleP = state.itemSalePrice !== '' ? Math.max(0, Number(state.itemSalePrice) || 0) : null;

    if (state.isCustomItemMode) {
      if (!state.customItemName.trim()) {
        alert('Custom item name is required.');
        return;
      }
      const item = {
        _id: String(Date.now()),
        product_name: state.customItemName.trim(),
        spec_details: state.customItemSpec.trim(),
        dimensions_text: state.customItemSpec.trim() || 'Custom Dimensions',
        is_customized: true,
        custom_dimensions: state.customItemSpec.trim(),
        quantity: state.itemQty > 0 ? state.itemQty : 1,
        item_cost_price: costP,
        item_sale_price: saleP,
        notes: state.itemNotes,
        technical_drawing_url: state.itemAttachedFile?.file_url || null,
        technical_drawing_name: state.itemAttachedFile?.file_name || null
      };
      state.cart.push(item);
      state.customItemName = '';
      state.customItemSpec = '';
      state.itemNotes = '';
      state.itemQty = 1;
      state.itemCostPrice = '';
      state.itemSalePrice = '';
      state.itemAttachedFile = null;
      render();
      return;
    }

    if (!state.selectedProduct) {
      alert('Please select a product from the catalog.');
      return;
    }

    const prod = state.selectedProduct;
    let baseUnitSale = (state.itemSalePrice !== '' && state.itemSalePrice !== null)
      ? Number(state.itemSalePrice)
      : Number(prod.selling_price || prod.mrp || 0);

    const discType = state.itemDiscountType || 'percent';
    const discVal = parseFloat(state.itemDiscountValue) || 0;
    let finalUnitSale = baseUnitSale;

    if (discVal > 0) {
      if (discType === 'percent') {
        if (prod.max_discount_percent && discVal > prod.max_discount_percent) {
          alert(`Discount (${discVal}%) exceeds maximum allowed discount of ${prod.max_discount_percent}% for this product.`);
          return;
        }
        finalUnitSale = Math.max(0, Math.round((baseUnitSale - ((baseUnitSale * discVal) / 100) + Number.EPSILON) * 100) / 100);
      } else {
        const maxAmt = prod.max_discount_amount || (prod.max_discount_percent ? (baseUnitSale * prod.max_discount_percent / 100) : null);
        if (maxAmt !== null && discVal > maxAmt) {
          alert(`Discount (৳${discVal}) exceeds maximum allowed discount of ৳${maxAmt} for this product.`);
          return;
        }
        finalUnitSale = Math.max(0, Math.round((baseUnitSale - discVal + Number.EPSILON) * 100) / 100);
      }
    }

    let dimText = 'Standard Dimensions';
    let isCustomized = false;

    if (state.isCustomSize) {
      isCustomized = true;
      if (state.customShape === 'round') {
        dimText = `Ø ${state.customDiameter || '—'} x ${state.customHeight || '—'} ${state.customUnit} (Custom)`;
      } else {
        dimText = `${state.customLength || '—'} x ${state.customWidth || '—'} x ${state.customHeight || '—'} ${state.customUnit} (Custom)`;
      }
    } else if (state.selectedSize) {
      if (state.selectedSize.diameter) {
        dimText = `Ø ${state.selectedSize.diameter} x ${state.selectedSize.height || '—'} ${state.selectedSize.unit || 'mm'} (Round)`;
      } else {
        dimText = `${state.selectedSize.length || '—'} x ${state.selectedSize.width || '—'} x ${state.selectedSize.height || '—'} ${state.selectedSize.unit || 'mm'}`;
      }
    }

    let specName = state.selectedSpec?.spec_name;
    let specDetails = state.selectedSpec?.spec_details;
    if (state.isCustomSpec) {
      isCustomized = true;
      specName = state.customSpecName.trim() || 'Custom Spec';
      specDetails = specName;
    }

    let colorName = state.selectedColor?.color_name;
    let colorCode = state.selectedColor?.color_code;
    if (state.isCustomColor) {
      isCustomized = true;
      colorName = state.customColorName.trim() || 'Custom Color';
      colorCode = null; // No color code needed for custom color
    }

    const item = {
      _id: String(Date.now()),
      product_id: state.selectedProduct.id,
      product_code: state.selectedProduct.product_code,
      product_name: state.selectedProduct.product_name,
      spec_id: state.isCustomSpec ? null : state.selectedSpec?.id,
      spec_name: specName,
      spec_details: specDetails,
      size_id: state.isCustomSize ? null : state.selectedSize?.id,
      dimensions_text: dimText,
      is_customized: isCustomized,
      custom_dimensions: isCustomized ? dimText : undefined,
      color_id: state.isCustomColor ? null : state.selectedColor?.id,
      color_name: colorName,
      color_code: colorCode,
      unit_sale_price: baseUnitSale,
      discount_type: discVal > 0 ? discType : null,
      discount_value: discVal > 0 ? discVal : null,
      quantity: state.itemQty > 0 ? state.itemQty : 1,
      item_cost_price: costP,
      item_sale_price: finalUnitSale,
      notes: state.itemNotes,
      technical_drawing_url: state.itemAttachedFile?.file_url || null,
      technical_drawing_name: state.itemAttachedFile?.file_name || null
    };

    state.cart.push(item);
    state.itemNotes = '';
    state.itemQty = 1;
    state.itemAttachedFile = null;
    state.isCustomSpec = false;
    state.customSpecName = '';
    state.isCustomColor = false;
    state.customColorName = '';
    state.itemDiscountType = 'percent';
    state.itemDiscountValue = '';
    render();
  }

  function handleRemoveCartItem(itemId) {
    state.cart = state.cart.filter(i => i._id !== itemId);
    render();
  }

  // ─── Item-Level Attachment Handlers ──────────────────────────────────────────
  async function handleItemFileSelected(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) {
      alert('File size exceeds the 20MB limit.');
      return;
    }
    state.itemUploadingFile = true;
    render();

    try {
      const formData = new FormData();
      formData.append('file', file);
      const headers = {};
      if (state.currentNonce) {
        headers['X-WP-Nonce'] = state.currentNonce;
      }
      const res = await fetch(apiUrl + 'upload-attachment', {
        method: 'POST',
        headers,
        credentials: 'same-origin',
        body: formData
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'Upload failed' }));
        throw new Error(err.error || err.message || 'Upload failed');
      }
      const data = await res.json();
      state.itemAttachedFile = {
        file_url: data.url,
        file_name: data.filename || file.name,
        file_type: file.type || ''
      };
    } catch (err) {
      alert('Attachment upload failed: ' + err.message);
    } finally {
      state.itemUploadingFile = false;
      render();
    }
  }

  function removeItemAttachedFile() {
    state.itemAttachedFile = null;
    render();
  }

  function toggleCustomSpec() {
    state.isCustomSpec = !state.isCustomSpec;
    render();
  }

  function toggleCustomColor() {
    state.isCustomColor = !state.isCustomColor;
    render();
  }

  // ─── Order-Level Attachment Handlers (Track Orders) ────────────────────────
  function openOrderAttach(orderId) {
    state.activeOrderAttachId = (state.activeOrderAttachId === orderId ? null : orderId);
    state.orderAttachForm = { fileUrl: '', fileName: '', note: '', previewUrl: '', uploading: false, saving: false, error: '' };
    render();
  }

  function closeOrderAttach() {
    state.activeOrderAttachId = null;
    state.orderAttachForm = { fileUrl: '', fileName: '', note: '', previewUrl: '', uploading: false, saving: false, error: '' };
    render();
  }

  async function handleOrderAttachFileSelected(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) {
      alert('File size exceeds the 20MB limit.');
      return;
    }
    state.orderAttachForm.uploading = true;
    state.orderAttachForm.error = '';
    render();

    try {
      const formData = new FormData();
      formData.append('file', file);
      const headers = {};
      if (state.currentNonce) {
        headers['X-WP-Nonce'] = state.currentNonce;
      }
      const res = await fetch(apiUrl + 'upload-attachment', {
        method: 'POST',
        headers,
        credentials: 'same-origin',
        body: formData
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'Upload failed' }));
        throw new Error(err.error || err.message || 'Upload failed');
      }
      const data = await res.json();
      state.orderAttachForm.fileUrl = data.url;
      state.orderAttachForm.fileName = data.filename || file.name;
      state.orderAttachForm.previewUrl = data.url;
    } catch (err) {
      state.orderAttachForm.error = err.message;
    } finally {
      state.orderAttachForm.uploading = false;
      render();
    }
  }

  async function handleOrderAttachSubmit(orderId) {
    if (!state.orderAttachForm.fileUrl) {
      state.orderAttachForm.error = 'Please select a file or capture a photo first.';
      render();
      return;
    }
    state.orderAttachForm.saving = true;
    state.orderAttachForm.error = '';
    render();

    try {
      await api(`orders/${orderId}/attach`, 'POST', {
        file_url: state.orderAttachForm.fileUrl,
        file_name: state.orderAttachForm.fileName,
        note: state.orderAttachForm.note
      });
      alert('Attachment successfully added to order!');
      state.activeOrderAttachId = null;
      state.orderAttachForm = { fileUrl: '', fileName: '', note: '', previewUrl: '', uploading: false, saving: false, error: '' };
      await fetchData();
    } catch (err) {
      state.orderAttachForm.error = err.message;
      state.orderAttachForm.saving = false;
      render();
    }
  }

  async function handleUploadAttachment(e) {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;

    state.uploadingAttachment = true;
    render();

    try {
      for (const file of files) {
        if (file.size > 20 * 1024 * 1024) {
          alert(`File "${file.name}" exceeds the 20MB limit.`);
          continue;
        }

        const formData = new FormData();
        formData.append('file', file);

        const headers = {};
        if (state.currentNonce) {
          headers['X-WP-Nonce'] = state.currentNonce;
        }

        const res = await fetch(apiUrl + 'upload-attachment', {
          method: 'POST',
          headers,
          credentials: 'same-origin',
          body: formData
        });

        if (!res.ok) {
          const err = await res.json().catch(() => ({ error: 'Upload failed' }));
          throw new Error(err.error || err.message || 'Upload failed');
        }

        const data = await res.json();
        if (!state.orderAttachments) state.orderAttachments = [];
        state.orderAttachments.push({
          name: data.filename || file.name,
          url: data.url,
          size: file.size,
          tier: data.tier,
          is_temp_offline: data.is_temp_offline || false
        });
      }
    } catch (err) {
      alert('Attachment upload failed: ' + err.message);
    } finally {
      state.uploadingAttachment = false;
      render();
    }
  }

  function handleRemoveAttachment(idx) {
    if (state.orderAttachments) {
      state.orderAttachments.splice(idx, 1);
      render();
    }
  }

  function handleDeliveryDaysChange(val) {
    state.customer.targetDeliveryDays = val;
    const days = parseInt(val, 10);
    if (!isNaN(days) && days > 0) {
      const deliveryDate = calculateWorkingDaysDate(new Date(), days);
      state.customer.targetDeliveryDate = formatDateYMD(deliveryDate);
    } else {
      state.customer.targetDeliveryDate = '';
    }
    render();
  }

  function handleDeliveryDateChange(val) {
    // Kept for backward compatibility but delivery days is the primary input now
    state.customer.targetDeliveryDate = val;
    render();
  }

  async function handleSubmitOrder(e) {
    e.preventDefault();
    if (state.cart.length === 0) {
      alert('Please add at least one product to your order.');
      return;
    }
    if (!state.customer.name || !state.customer.name.trim()) {
      alert('Customer Name is required.');
      return;
    }
    if (!state.customer.referenceBillNo || !state.customer.referenceBillNo.trim()) {
      alert('Reference Bill Number is mandatory. Please enter the reference bill number.');
      return;
    }

    // All roles: working days input is mandatory
    const days = parseInt(state.customer.targetDeliveryDays, 10);
    if (!days || days <= 0) {
      alert('Targeted Delivery Day(s) is mandatory. Please enter the number of working-day turnaround days.');
      return;
    }
    if (!state.customer.targetDeliveryDate) {
      const deliveryDate = calculateWorkingDaysDate(new Date(), days);
      state.customer.targetDeliveryDate = formatDateYMD(deliveryDate);
    }

    const totalSale = state.cart.reduce((sum, item) => sum + ((parseFloat(item.item_sale_price) || 0) * (item.quantity || 1)), 0);
    const moneyReceivedNum = state.moneyReceived !== '' && state.moneyReceived !== null && state.moneyReceived !== undefined
      ? Math.max(0, parseFloat(state.moneyReceived) || 0)
      : 0;

    if (totalSale > 0 && moneyReceivedNum > totalSale + 0.01) {
      alert(`Money received (৳${moneyReceivedNum.toLocaleString()}) cannot exceed total order price (৳${totalSale.toLocaleString()}).`);
      return;
    }

    const amountDue = totalSale > 0 ? Math.max(0, Math.round((totalSale - moneyReceivedNum + Number.EPSILON) * 100) / 100) : 0;
    const paymentStatus = totalSale > 0 && amountDue <= 0 ? 'paid' : (moneyReceivedNum > 0 ? 'partial' : 'unpaid');
    const productionHold = amountDue > 0;

    const submitBtn = document.getElementById('le-make-submit-order-btn');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.innerText = 'Submitting Order...';
    }

    try {
      const attachmentUrls = (state.orderAttachments || [])
        .map(a => (typeof a === 'string' ? a : a?.url))
        .filter(Boolean);

      const payload = {
        furniture_name: state.cart.length === 1 
          ? state.cart[0].product_name 
          : `${state.cart[0].product_name} (+${state.cart.length - 1} items)`,
        reference_bill_no: state.customer.referenceBillNo.trim(),
        target_delivery_days: state.customer.targetDeliveryDays ? parseInt(state.customer.targetDeliveryDays, 10) : null,
        customer_name: state.customer.name.trim(),
        customer_phone: state.customer.phone ? state.customer.phone.trim() : null,
        customer_email: state.customer.email ? state.customer.email.trim() : '',
        shipping_address: state.customer.address,
        location_landmark: state.customer.landmark,
        receiver_name: state.customer.receiverName,
        receiver_phone: state.customer.receiverPhone,
        special_instructions: state.customer.instructions,
        priority: state.customer.priority,
        target_delivery_date: state.customer.targetDeliveryDate,
        delivery_date: state.customer.targetDeliveryDate,
        requested_delivery_date: state.customer.requestedDeliveryDate || null,
        sale_price: totalSale,
        final_price: totalSale,
        money_received: moneyReceivedNum,
        amount_due: amountDue,
        payment_status: paymentStatus,
        production_hold: productionHold,
        items: state.cart,
        invoice_attachment_urls: attachmentUrls,
        attachments: attachmentUrls
      };

      await api('orders', 'POST', payload);
      alert('Order successfully submitted!');

      // Reset form & reload data
      state.cart = [];
      state.orderAttachments = [];
      state.moneyReceived = '';
      state.itemDiscountType = 'percent';
      state.itemDiscountValue = '';
      state.customer = {
        name: '', phone: '', email: '', address: '', landmark: '',
        receiverName: '', receiverPhone: '', instructions: '',
        priority: 'Normal', targetDeliveryDate: '', requestedDeliveryDate: '',
        referenceBillNo: '', targetDeliveryDays: ''
      };
      state.currentTab = 'track_orders';
      await fetchData();
    } catch (err) {
      alert('Failed to place order: ' + err.message);
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.innerText = 'Submit Production Order';
      }
    }
  }

  // ─── Payment & Production Hold Modal Handlers ──────────────────────────────
  function openPaymentModal(order) {
    state.paymentModalOrder = order;
    state.paymentAmount = (order.amount_due && Number(order.amount_due) > 0) ? String(order.amount_due) : '';
    state.paymentMethod = 'CASH';
    state.paymentRef = '';
    state.paymentNotes = '';
    state.paymentError = '';
    state.submittingPayment = false;
    render();
  }

  function closePaymentModal() {
    state.paymentModalOrder = null;
    render();
  }

  async function handleRecordPaymentSubmit(e) {
    e.preventDefault();
    if (!state.paymentModalOrder) return;
    const amt = parseFloat(state.paymentAmount);
    if (isNaN(amt) || amt <= 0) {
      state.paymentError = 'Please enter a valid positive payment amount.';
      render();
      return;
    }
    state.submittingPayment = true;
    state.paymentError = '';
    render();

    try {
      await api(`orders/${state.paymentModalOrder.id}/payments`, 'POST', {
        amount: amt,
        payment_method: state.paymentMethod,
        reference: state.paymentRef || undefined,
        notes: state.paymentNotes || undefined
      });
      state.paymentModalOrder = null;
      await fetchData();
      showToast('Payment Recorded', `Payment of ৳${amt.toLocaleString()} recorded successfully.`);
    } catch (err) {
      state.paymentError = err.message || 'Failed to record payment';
      state.submittingPayment = false;
      render();
    }
  }

  function openApprovalRequestModal(order) {
    state.approvalRequestModalOrder = order;
    state.approvalRequestNotes = '';
    state.approvalRequestError = '';
    state.submittingApprovalRequest = false;
    render();
  }

  function closeApprovalRequestModal() {
    state.approvalRequestModalOrder = null;
    render();
  }

  async function handleSubmitApprovalRequest(e) {
    e.preventDefault();
    if (!state.approvalRequestModalOrder) return;
    if (!state.approvalRequestNotes.trim()) {
      state.approvalRequestError = 'Please enter justification notes for the administrator.';
      render();
      return;
    }
    state.submittingApprovalRequest = true;
    state.approvalRequestError = '';
    render();

    try {
      await api(`orders/${state.approvalRequestModalOrder.id}/request-approval`, 'POST', {
        notes: state.approvalRequestNotes
      });
      state.approvalRequestModalOrder = null;
      await fetchData();
      showToast('Override Requested', 'Production approval request submitted to Administrator.');
    } catch (err) {
      state.approvalRequestError = err.message || 'Failed to submit approval request';
      state.submittingApprovalRequest = false;
      render();
    }
  }

  function openApprovalDecisionModal(order, decision) {
    state.approvalDecisionModalOrder = order;
    state.approvalDecisionType = decision || 'approved';
    state.approvalDecisionNotes = '';
    state.approvalDecisionError = '';
    state.submittingApprovalDecision = false;
    render();
  }

  function closeApprovalDecisionModal() {
    state.approvalDecisionModalOrder = null;
    render();
  }

  async function handleSubmitApprovalDecision(e) {
    e.preventDefault();
    if (!state.approvalDecisionModalOrder) return;
    state.submittingApprovalDecision = true;
    state.approvalDecisionError = '';
    render();

    try {
      await api(`orders/${state.approvalDecisionModalOrder.id}/decide-approval`, 'POST', {
        decision: state.approvalDecisionType,
        notes: state.approvalDecisionNotes || undefined
      });
      state.approvalDecisionModalOrder = null;
      await fetchData();
      showToast('Decision Saved', `Production override decision "${state.approvalDecisionType}" recorded.`);
    } catch (err) {
      state.approvalDecisionError = err.message || 'Failed to record decision';
      state.submittingApprovalDecision = false;
      render();
    }
  }

  async function openViewPaymentsModal(order) {
    state.viewPaymentsModalOrder = order;
    state.loadingPayments = true;
    state.orderPayments = [];
    render();

    try {
      const pmts = await api(`orders/${order.id}/payments`, 'GET');
      state.orderPayments = Array.isArray(pmts) ? pmts : [];
    } catch (err) {
      console.error('Failed to load payments:', err);
      state.orderPayments = [];
    } finally {
      state.loadingPayments = false;
      render();
    }
  }

  function closeViewPaymentsModal() {
    state.viewPaymentsModalOrder = null;
    state.orderPayments = [];
    render();
  }

  async function openDiffModal(order) {
    state.activeDiffOrder = order;
    state.diffModalOpen = true;
    state.diffLoading = true;
    render();

    try {
      const currentVer = order.current_version || 1;
      const prevVer = order.approved_version || (currentVer > 1 ? currentVer - 1 : 1);
      const diff = await api(`orders/${order.id}/diff?v_from=${prevVer}&v_to=${currentVer}`);
      state.diffData = diff;
    } catch (err) {
      console.error(err);
      state.diffData = null;
    } finally {
      state.diffLoading = false;
      render();
    }
  }

  async function openHistoryModal(product) {
    state.historyModalProduct = product;
    state.historyModalOpen = true;
    state.historyLoading = true;
    render();

    try {
      const history = await api(`products/${product.id}/history`);
      state.historyData = history;
    } catch (err) {
      console.error(err);
      state.historyData = null;
    } finally {
      state.historyLoading = false;
      render();
    }
  }

  async function handleApproveVersion(orderId, versionNumber) {
    if (!confirm(`Are you sure you want to approve Version v${versionNumber} and proceed to production?`)) return;

    try {
      await api(`orders/${orderId}/approve`, 'POST', { version_number: versionNumber });
      alert('Order approved! Production has been initiated.');
      state.diffModalOpen = false;
      await fetchData();
    } catch (err) {
      alert('Failed to approve order: ' + err.message);
    }
  }

  async function handleRejectVersion(orderId, versionNumber) {
    const reason = prompt('Please describe why this modification is rejected (what needs to be revised):');
    if (!reason) return;

    try {
      await api(`orders/${orderId}/reject`, 'POST', { version_number: versionNumber, reason });
      alert('Revision request sent to the furniture designer.');
      state.diffModalOpen = false;
      await fetchData();
    } catch (err) {
      alert('Failed to reject order: ' + err.message);
    }
  }

  // ─── Device Detection (Mobile Camera vs PC File Picker) ──────────────────
  function isMobileDevice() {
    return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent) 
      || (window.matchMedia && window.matchMedia('(max-width: 768px)').matches && 'ontouchstart' in window);
  }

  // ─── Real-Time Notifications & Toasts ─────────────────────────────────────
  function showToast(title, message, photoUrl = null) {
    const id = Date.now() + Math.random();
    state.toasts.push({ id, title, message, photoUrl });
    renderToasts();
    setTimeout(() => {
      state.toasts = state.toasts.filter(t => t.id !== id);
      renderToasts();
    }, 6500);
  }

  function renderToasts() {
    let container = document.getElementById('le-make-toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'le-make-toast-container';
      container.className = 'le-make-toast-container';
      document.body.appendChild(container);
    }
    if (state.toasts.length === 0) {
      container.innerHTML = '';
      return;
    }
    container.innerHTML = state.toasts.map(t => `
      <div class="le-make-toast">
        <span style="font-size: 1.25rem;">🔔</span>
        <div style="flex: 1; min-width: 0;">
          <strong style="display: block; color: #ffffff; font-size: 0.85rem; margin-bottom: 2px;">${escapeHtml(t.title)}</strong>
          <span style="color: #cbd5e1; font-size: 0.78rem; display: block; line-height: 1.3;">${escapeHtml(t.message)}</span>
        </div>
        ${t.photoUrl ? `<img src="${escapeHtml(resolveMediaUrl(t.photoUrl))}" style="width: 36px; height: 36px; border-radius: 4px; object-fit: cover;" />` : ''}
      </div>
    `).join('');
  }

  function processNotifications(newList, unreadCount) {
    state.notifications = newList;
    state.unreadNotifsCount = typeof unreadCount === 'number' ? unreadCount : newList.filter(n => !n.is_read).length;

    // Detect new unread notification
    const newestUnread = newList.find(n => !n.is_read && n.id > state.lastSeenNotifId);
    if (newestUnread) {
      state.lastSeenNotifId = Math.max(state.lastSeenNotifId, newestUnread.id);
      showToast(newestUnread.title, newestUnread.message, newestUnread.metadata?.photo_url);

      // Browser Web Push Notification
      if ('Notification' in window && Notification.permission === 'granted') {
        try {
          new Notification(newestUnread.title, {
            body: newestUnread.message,
            icon: newestUnread.metadata?.photo_url || undefined
          });
        } catch (e) {
          console.warn('Web notification notice:', e);
        }
      }
    }
  }

  async function requestNotificationPermission() {
    if ('Notification' in window && Notification.permission === 'default') {
      const perm = await Notification.requestPermission();
      if (perm === 'granted') {
        showToast('Push Alerts Active', 'You will now receive desktop alerts for production updates.');
      }
      render();
    }
  }

  async function markNotificationRead(id) {
    try {
      await api(`notifications/${id}/read`, 'POST');
      const item = state.notifications.find(n => n.id === id);
      if (item) item.is_read = true;
      state.unreadNotifsCount = Math.max(0, state.unreadNotifsCount - 1);
      render();
    } catch (e) {
      console.warn(e);
    }
  }

  async function markAllNotificationsRead() {
    try {
      await api('notifications/read-all', 'POST');
      state.notifications.forEach(n => n.is_read = true);
      state.unreadNotifsCount = 0;
      render();
    } catch (e) {
      console.warn(e);
    }
  }

  function toggleNotifDrawer() {
    state.notifDrawerOpen = !state.notifDrawerOpen;
    render();
  }

  function renderNotificationDrawer() {
    return `
      <div class="le-make-notif-drawer">
        <div class="le-make-notif-header">
          <div style="font-weight: 700; font-size: 0.9rem; color: var(--le-color-dark); display: flex; align-items: center; gap: 6px;">
            <span>🔔</span> Notifications
            ${state.unreadNotifsCount > 0 ? `<span style="background: rgba(220,38,38,0.1); color: #dc2626; font-size: 0.72rem; padding: 2px 6px; border-radius: 10px; font-weight: 700;">${state.unreadNotifsCount} new</span>` : ''}
          </div>
          <div style="display: flex; gap: 6px; align-items: center;">
            ${('Notification' in window && Notification.permission === 'default') ? `
              <button type="button" class="le-make-btn le-make-btn-sm" style="font-size: 0.72rem; padding: 2px 6px; background: rgba(2,132,199,0.1); color: #0284c7; border: 1px solid rgba(2,132,199,0.2);" onclick="window.LE_MAKE.requestNotificationPermission()">
                Enable Push
              </button>
            ` : ''}
            <button type="button" class="le-make-btn le-make-btn-secondary le-make-btn-sm" style="font-size: 0.72rem; padding: 2px 8px;" onclick="window.LE_MAKE.markAllNotificationsRead()">
              Mark all read
            </button>
          </div>
        </div>

        <div class="le-make-notif-list">
          ${state.notifications.length === 0 ? `
            <div style="padding: 2rem; text-align: center; color: var(--le-color-muted); font-size: 0.82rem;">
              No recent notifications.
            </div>
          ` : state.notifications.map(n => `
            <div class="le-make-notif-item ${!n.is_read ? 'unread' : ''}" onclick="window.LE_MAKE.handleNotificationClick(${Number(n.id)})">
              <div class="le-make-notif-icon">
                ${n.metadata?.stage ? '🛠️' : (n.title.includes('Approved') ? '✅' : '📢')}
              </div>
              <div class="le-make-notif-content">
                <div class="le-make-notif-title">${escapeHtml(n.title)}</div>
                <div class="le-make-notif-desc">${escapeHtml(n.message)}</div>
                <div style="display: flex; justify-content: space-between; align-items: center; margin-top: 4px;">
                  <span class="le-make-notif-time">${n.created_at ? new Date(n.created_at).toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'}) : ''}</span>
                  ${n.metadata?.photo_url ? `
                    <a href="${escapeHtml(n.metadata.photo_url)}" target="_blank" rel="noopener noreferrer" style="font-size: 0.72rem; color: #0284c7; font-weight: 600; text-decoration: underline;" onclick="event.stopPropagation()">
                      📷 View Photo
                    </a>
                  ` : ''}
                </div>
              </div>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  }

  // ─── Factory Manager Production Workbench ──────────────────────────────────
  function openStageUpdate(order) {
    if (order.production_hold && order.admin_approval_status !== 'approved' && !state.user?.isAdmin) {
      alert(`Production Hold Active: Order #${order.order_number || order.id} has an unpaid balance of ৳${Number(order.amount_due || 0).toLocaleString()}. Production cannot advance until full payment is recorded or an administrator approves an override.`);
      return;
    }

    state.activeStageUpdateOrder = order;
    const currentIdx = PRODUCTION_STAGES.indexOf(order.status);
    let nextStage = PRODUCTION_STAGES[0];
    if (currentIdx >= 0) {
      if (currentIdx < PRODUCTION_STAGES.length - 1) {
        nextStage = PRODUCTION_STAGES[currentIdx + 1];
      } else {
        nextStage = PRODUCTION_STAGES[currentIdx];
      }
    }

    state.stageUpdateForm = {
      stage: nextStage,
      note: '',
      photoUrl: order.current_stage_photo || '',
      previewUrl: order.current_stage_photo || '',
      uploading: false,
      saving: false,
      error: ''
    };
    render();
  }

  function closeStageUpdate() {
    state.activeStageUpdateOrder = null;
    render();
  }

  async function handleStagePhotoSelected(event) {
    const file = event.target.files?.[0];
    if (!file) return;

    const preview = URL.createObjectURL(file);
    state.stageUpdateForm.previewUrl = preview;
    state.stageUpdateForm.uploading = true;
    state.stageUpdateForm.error = '';
    render();

    try {
      const formData = new FormData();
      formData.append('file', file);

      const headers = {};
      if (state.currentNonce) {
        headers['X-WP-Nonce'] = state.currentNonce;
      }

      const res = await fetch(apiUrl + 'upload-attachment', {
        method: 'POST',
        headers,
        body: formData,
        credentials: 'same-origin'
      });

      if (!res.ok) {
        throw new Error('Failed to upload image. Please try again.');
      }

      const data = await res.json();
      if (data && data.url) {
        state.stageUpdateForm.photoUrl = data.url;
      } else {
        throw new Error('Upload succeeded but no file URL was returned');
      }
    } catch (err) {
      console.error('Stage photo upload failed:', err);
      state.stageUpdateForm.error = 'Photo upload failed: ' + err.message;
    } finally {
      state.stageUpdateForm.uploading = false;
      render();
    }
  }

  async function handleStageSubmit(orderId) {
    const { stage, note, photoUrl } = state.stageUpdateForm;
    if (!stage) {
      alert('Please select a production stage.');
      return;
    }

    const currentOrder = state.activeStageUpdateOrder;
    if (currentOrder?.production_hold && currentOrder?.admin_approval_status !== 'approved' && !state.user?.isAdmin) {
      alert(`Cannot advance stage: This order is on Production Hold due to an unpaid balance of ৳${Number(currentOrder.amount_due || 0).toLocaleString()}. Full payment or an administrator override approval is required before production can proceed.`);
      return;
    }

    const currentIdx = PRODUCTION_STAGES.indexOf(currentOrder?.status);
    const targetIdx = PRODUCTION_STAGES.indexOf(stage);

    if (targetIdx === -1) {
      alert('Invalid production stage selected.');
      return;
    }

    if (currentIdx === -1) {
      if (targetIdx !== 0) {
        alert(`Stages must be updated sequentially. The initial stage must be "${PRODUCTION_STAGES[0]}".`);
        return;
      }
    } else if (targetIdx > currentIdx + 1) {
      alert(`Stages must be updated sequentially. The next required stage is "${PRODUCTION_STAGES[currentIdx + 1]}". You cannot skip ahead.`);
      return;
    }

    state.stageUpdateForm.saving = true;
    state.stageUpdateForm.error = '';
    render();

    try {
      await api(`orders/${orderId}/stage-update`, 'POST', {
        stage,
        note,
        photo_url: photoUrl
      });

      showToast('Stage Updated!', `Order #${orderId} progressed to "${stage}". Stakeholders notified.`);
      state.activeStageUpdateOrder = null;
      await fetchData();
    } catch (err) {
      state.stageUpdateForm.error = err.message || 'Failed to update stage';
      state.stageUpdateForm.saving = false;
      render();
    }
  }

  // ─── Render Components ─────────────────────────────────────────────────────

  function renderCostingRequestsView() {
    const user = state.user || {};
    const urls = list => (list || []).map((url, i) => {
      const path = String(url || '').split('?')[0].toLowerCase();
      const previewable = /\.(dxf|pdf|png|jpe?g|webp|gif|bmp)$/.test(path);
      return previewable ? `<span>${renderDrawingButton(url, `Reference ${i + 1}`)}<a target="_blank" rel="noopener" href="${escapeHtml(resolveMediaUrl(url))}">Download</a></span>` : `<a target="_blank" rel="noopener" href="${escapeHtml(resolveMediaUrl(url))}">File ${i + 1}</a>`;
    }).join(' ');
    const rows = state.costingRequests.filter(row => !state.costingSearch || JSON.stringify(row).toLowerCase().includes(state.costingSearch.toLowerCase()));
    return `<section class="le-make-panel" style="padding:20px"><h2>MAKE Requestion</h2><p>Request costing for custom furniture before placing an order.</p>
      ${user.canCreateCostingRequest ? `<form onsubmit="window.LE_MAKE.submitCostingRequest(event)" class="le-make-subpanel" style="padding:16px"><h3>New costing request</h3><div class="le-make-grid-2"><input class="le-make-input" placeholder="Customer name (optional)" oninput="window.LE_MAKE.state.costingForm.customer_name=this.value"><input class="le-make-input" placeholder="Phone (optional)" oninput="window.LE_MAKE.state.costingForm.customer_phone=this.value"></div>
      ${state.costingForm.items.map((item, index) => `<div class="le-make-subpanel" style="padding:12px;margin-top:12px"><div class="le-make-grid-2"><input class="le-make-input" placeholder="Furniture item ${index + 1}" value="${escapeHtml(item.item_name)}" oninput="window.LE_MAKE.state.costingForm.items[${index}].item_name=this.value" required><input class="le-make-input" type="number" min="0.001" step="0.001" value="${escapeHtml(item.quantity)}" oninput="window.LE_MAKE.state.costingForm.items[${index}].quantity=this.value" required></div><textarea class="le-make-textarea" placeholder="Product remarks" oninput="window.LE_MAKE.state.costingForm.items[${index}].remarks=this.value">${escapeHtml(item.remarks)}</textarea><label>Item files<input type="file" multiple onchange="window.LE_MAKE.uploadCostingFiles(this.files,'item',${index})"></label>${urls(item.file_urls)}${index ? `<button type="button" class="le-make-btn le-make-btn-danger" onclick="window.LE_MAKE.removeCostingItem(${index})">Remove</button>` : ''}</div>`).join('')}
      <button type="button" class="le-make-btn le-make-btn-secondary" onclick="window.LE_MAKE.addCostingItem()">+ Add product</button><textarea class="le-make-textarea" placeholder="Overall remarks" oninput="window.LE_MAKE.state.costingForm.remarks=this.value">${escapeHtml(state.costingForm.remarks)}</textarea><label>Request files<input type="file" multiple onchange="window.LE_MAKE.uploadCostingFiles(this.files,'request')"></label>${urls(state.costingForm.file_urls)}<button class="le-make-btn le-make-btn-primary">Submit request</button></form>` : ''}
      <div class="le-make-subpanel" style="padding:16px;margin-top:18px"><div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap"><h3>Requests</h3><input class="le-make-input" placeholder="Search requests" value="${escapeHtml(state.costingSearch)}" oninput="window.LE_MAKE.searchCosting(this.value)"></div>
      ${rows.length ? rows.map(request => `<article class="le-make-subpanel" style="padding:14px;margin:12px 0"><strong>${escapeHtml(request.request_number || `Request #${request.id}`)}</strong> · ${escapeHtml(request.status || 'submitted')}<div>${escapeHtml(request.requester_name || '')}${request.customer_name ? ` · ${escapeHtml(request.customer_name)}` : ''}${request.customer_phone ? ` · ${escapeHtml(request.customer_phone)}` : ''}</div><p>${escapeHtml(request.remarks || '')}</p>${urls(request.file_urls)}${user.canDeleteCostingRequest ? `<button class="le-make-btn le-make-btn-danger le-make-btn-sm" onclick="window.LE_MAKE.deleteCostingRequest(${Number(request.id)})">Delete</button>` : ''}
      ${(request.items || []).map(item => { const price = state.pricingForms[item.id] || {}; return `<div class="le-make-subpanel" style="padding:12px;margin-top:12px"><strong>${escapeHtml(item.product_name || item.item_name)}</strong> · Qty ${escapeHtml(item.quantity)} · ${escapeHtml(item.status || 'submitted')}<p>${escapeHtml(item.remarks || '')}</p>${urls(item.file_urls)}${item.product_drawing_url ? renderDrawingButton(item.product_drawing_url, 'Customer product drawing') : ''}${item.blueprint_url ? renderDrawingButton(item.blueprint_url, 'Production blueprint') : ''}${item.product_image ? renderDrawingButton(item.product_image, 'Product image') : ''}
      ${user.canPriceCostingRequest ? `<div class="le-make-grid-2"><input class="le-make-input" placeholder="Product name *" value="${escapeHtml(price.product_name ?? item.product_name ?? '')}" oninput="window.LE_MAKE.setPricing(${Number(item.id)},'product_name',this.value)"><input class="le-make-input" placeholder="Product code *" value="${escapeHtml(price.product_code ?? item.product_code ?? '')}" oninput="window.LE_MAKE.setPricing(${Number(item.id)},'product_code',this.value)"><input class="le-make-input" type="number" min="0" step="0.01" placeholder="Cost price *" value="${escapeHtml(price.cost_price ?? item.cost_price ?? '')}" oninput="window.LE_MAKE.setPricing(${Number(item.id)},'cost_price',this.value)"><input class="le-make-input" type="number" min="0" step="0.01" placeholder="Sale price *" value="${escapeHtml(price.sale_price ?? item.sale_price ?? '')}" oninput="window.LE_MAKE.setPricing(${Number(item.id)},'sale_price',this.value)"></div><textarea class="le-make-textarea" placeholder="Designer notes" oninput="window.LE_MAKE.setPricing(${Number(item.id)},'designer_notes',this.value)">${escapeHtml(price.designer_notes || item.designer_notes || '')}</textarea><label>Image<input type="file" onchange="window.LE_MAKE.uploadCostingFiles(this.files,'price',${Number(item.id)},'product_image')"></label><label>Production blueprint<input type="file" onchange="window.LE_MAKE.uploadCostingFiles(this.files,'price',${Number(item.id)},'blueprint_url')"></label><label>Customer drawing<input type="file" onchange="window.LE_MAKE.uploadCostingFiles(this.files,'price',${Number(item.id)},'product_drawing_url')"></label><button class="le-make-btn le-make-btn-primary" onclick="window.LE_MAKE.saveCostingPrice(${Number(request.id)},${Number(item.id)})">Save price and create product</button>` : ''}
      ${user.canOrderCostingRequest && item.status === 'priced' ? `<button class="le-make-btn le-make-btn-primary" onclick="window.LE_MAKE.beginCostingOrder(${Number(request.id)},${Number(item.id)})">Place order</button>` : ''}${item.sale_price !== undefined ? `<strong> Sale: ৳${Number(item.sale_price || 0).toLocaleString()}</strong>` : ''}${item.cost_price !== undefined ? `<strong> Cost: ৳${Number(item.cost_price || 0).toLocaleString()}</strong>` : ''}</div>`; }).join('')}</article>`).join('') : '<p>No requests found.</p>'}</div></section>`;
  }

  function renderNavbar() {
    const user = state.user || {};

    return `
      ${user.isSuperadmin && !state.nasOnline ? `
        <div class="le-make-offline-banner">
          <div style="display: flex; align-items: center; gap: 10px;">
            <span style="font-size: 1.15rem;">⚠️</span>
            <div>
              <strong>Service Offline</strong> &mdash; Order sync status degraded.
            </div>
          </div>
          <button type="button" class="le-make-btn le-make-btn-secondary le-make-btn-sm" style="background: rgba(255,255,255,0.95); white-space: nowrap;" onclick="window.LE_MAKE.retryNasConnection()">
            🔄 Check Status
          </button>
        </div>
      ` : ''}

      <div class="le-make-header">
        <div class="le-make-nav-tabs">
          <button class="le-make-nav-btn ${state.currentTab === 'dashboard' ? 'active' : ''}" onclick="window.LE_MAKE.setTab('dashboard')">
            📊 Overview
          </button>
          <button class="le-make-nav-btn ${state.currentTab === 'catalog' ? 'active' : ''}" onclick="window.LE_MAKE.setTab('catalog')">
            🪑 Catalog
          </button>
          <button class="le-make-nav-btn ${state.currentTab === 'create_order' ? 'active' : ''}" onclick="window.LE_MAKE.setTab('create_order')">
            ➕ New Order
          </button>
          ${(user.canReadCostingRequests || user.canCreateCostingRequest) ? `<button class="le-make-nav-btn ${state.currentTab === 'requestion' ? 'active' : ''}" onclick="window.LE_MAKE.setTab('requestion')">📝 Requestion</button>` : ''}
          <button class="le-make-nav-btn ${state.currentTab === 'track_orders' ? 'active' : ''}" onclick="window.LE_MAKE.setTab('track_orders')">
            📦 Orders &amp; Approvals ${state.stats.action_required > 0 ? `<span class="le-make-badge le-make-badge-action-required" style="margin-left:4px;">${state.stats.action_required}</span>` : ''}
          </button>
        </div>

        <div class="le-make-header-right">
          <!-- Notification Bell & Badge -->
          <div class="le-make-notif-btn-wrapper">
            <button type="button" class="le-make-notif-btn" title="Production Notifications" onclick="window.LE_MAKE.toggleNotifDrawer()">
              🔔
              ${state.unreadNotifsCount > 0 ? `<span class="le-make-notif-badge">${state.unreadNotifsCount}</span>` : ''}
            </button>
            ${state.notifDrawerOpen ? renderNotificationDrawer() : ''}
          </div>

          <div class="le-make-user-pill">
            <div class="le-make-user-info">
              <span class="le-make-user-name">${escapeHtml(user.name || 'User')}</span>
              <span class="le-make-user-role">${escapeHtml(user.roleName || 'Salesperson')}</span>
            </div>
            <button class="le-make-btn le-make-btn-secondary le-make-btn-sm le-make-logout-btn" title="Sign out" onclick="window.LE_MAKE.handleLogout()">
              🚪 Logout
            </button>
          </div>
        </div>
      </div>
    `;
  }

  function renderStats() {
    return `
      <div class="le-make-stats-grid">
        <div class="le-make-stat-card">
          <div class="le-make-stat-icon le-make-stat-icon-orders">📋</div>
          <div>
            <div class="le-make-stat-val">${state.stats.total}</div>
            <div class="le-make-stat-lbl">Total Orders</div>
          </div>
        </div>

        <div class="le-make-stat-card">
          <div class="le-make-stat-icon le-make-stat-icon-review">⏳</div>
          <div>
            <div class="le-make-stat-val">${state.stats.pending_pricing}</div>
            <div class="le-make-stat-lbl">Pending Review</div>
          </div>
        </div>

        <div class="le-make-stat-card" style="${state.stats.action_required > 0 ? 'border-color: var(--le-accent); background: #fffaf7;' : ''}">
          <div class="le-make-stat-icon le-make-stat-icon-action">🔔</div>
          <div>
            <div class="le-make-stat-val" style="${state.stats.action_required > 0 ? 'color: var(--le-accent);' : ''}">${state.stats.action_required}</div>
            <div class="le-make-stat-lbl">Action Required</div>
          </div>
        </div>

        <div class="le-make-stat-card">
          <div class="le-make-stat-icon le-make-stat-icon-production">⚙️</div>
          <div>
            <div class="le-make-stat-val">${state.stats.in_production}</div>
            <div class="le-make-stat-lbl">In Production</div>
          </div>
        </div>

        <div class="le-make-stat-card">
          <div class="le-make-stat-icon le-make-stat-icon-delivered">✅</div>
          <div>
            <div class="le-make-stat-val">${state.stats.delivered}</div>
            <div class="le-make-stat-lbl">Delivered</div>
          </div>
        </div>
      </div>
    `;
  }

  function renderDashboardView() {
    const recentOrders = state.orders.slice(0, 5);

    return `
      ${renderStats()}

      <div class="le-make-panel">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 1.25rem;">
          <h3 class="le-make-section-title" style="margin: 0;">Recent Production Orders</h3>
          <button class="le-make-btn le-make-btn-primary le-make-btn-sm" onclick="window.LE_MAKE.setTab('create_order')">
            ➕ Place New Order
          </button>
        </div>

        ${recentOrders.length === 0 ? `
          <div style="text-align: center; padding: 2.5rem; color: var(--le-color-muted);">
            No production orders recorded yet. Click "Place New Order" to start.
          </div>
        ` : `
          <div class="le-make-table-container">
            <table class="le-make-table">
              <thead>
                <tr>
                  <th>Order Ref</th>
                  <th>Furniture Item</th>
                  <th>Customer</th>
                  <th>Landmark</th>
                  <th>Target Date</th>
                  <th>Status</th>
                  <th>Approval</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                ${recentOrders.map(o => `
                  <tr>
                    <td><code style="font-family: var(--le-font-mono); font-weight: 700; color: var(--le-accent); font-size: 0.85rem;">${escapeHtml(o.order_number || `#${o.id}`)}</code></td>
                    <td><strong style="color: var(--le-color-dark);">${escapeHtml(o.furniture_name)}</strong> (x${o.quantity})</td>
                    <td>${escapeHtml(o.customer_name || '—')}</td>
                    <td style="color: var(--le-accent); font-weight: 600;">${escapeHtml(o.location_landmark || '—')}</td>
                    <td>${(o.target_delivery_date || o.delivery_date) ? new Date(o.target_delivery_date || o.delivery_date).toLocaleDateString() : 'TBD'}</td>
                    <td><span class="le-make-badge" style="background: var(--le-color-bg-alt); color: var(--le-color-dark); border: 1px solid var(--le-color-border-subtle);">${escapeHtml(o.status)}</span></td>
                    <td>${renderApprovalBadge(o.approval_status, o.current_version)}</td>
                    <td>
                      ${(o.approval_status === 'modification_pending_approval' || o.approval_status === 'priced') ? `
                        <button class="le-make-btn le-make-btn-primary le-make-btn-sm" onclick="window.LE_MAKE.openDiffModal(${JSON.stringify(o).replace(/"/g, '&quot;')})">
                          Review &amp; Approve
                        </button>
                      ` : `
                        <button class="le-make-btn le-make-btn-secondary le-make-btn-sm" onclick="window.LE_MAKE.setTab('track_orders')">
                          Details
                        </button>
                      `}
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        `}
      </div>
    `;
  }

  function renderCatalogView() {
    const displayedProducts = state.catalogSearch
      ? state.products.filter(p => matchProductSearch(p, state.catalogSearch))
      : state.products;

    return `
      <div class="le-make-panel">
        <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px; margin-bottom: 1.5rem;">
          <div>
            <h3 class="le-make-section-title" style="margin: 0 0 4px;">Product Catalog</h3>
            <p style="margin: 0; font-size: 0.82rem; color: var(--le-color-muted);">Browse catalog models, technical specifications, dimensional sizes, and past order history.</p>
          </div>

          <div style="display: flex; gap: 10px; width: 100%; max-width: 320px;">
            <input type="text" class="le-make-input" placeholder="Search by name, code, size, color, spec..." 
              value="${escapeHtml(state.catalogSearch)}" 
              oninput="window.LE_MAKE.handleCatalogSearch(this.value)" />
          </div>
        </div>

        ${displayedProducts.length === 0 ? `
          <div style="text-align: center; padding: 2.5rem; background: #fafafa; border: 1px dashed var(--le-color-border); border-radius: 8px;">
            <div style="font-size: 2rem; margin-bottom: 8px;">🔍</div>
            <div style="font-weight: 700; color: var(--le-color-dark); margin-bottom: 4px;">No products match your search</div>
            <div style="font-size: 0.82rem; color: var(--le-color-muted);">Try searching for model code, dimensions (e.g. 1200x1200), material, finish, or color.</div>
          </div>
        ` : `
          <div class="le-make-product-grid">
            ${displayedProducts.map(p => `
              <div class="le-make-product-card" style="cursor: default;">
                ${p.main_image ? `<img src="${escapeHtml(resolveMediaUrl(p.main_image))}" class="le-make-product-img" alt="${escapeHtml(p.product_name)}" />` : `<div class="le-make-product-img" style="display:flex;align-items:center;justify-content:center;color:var(--le-color-light);font-size:32px;">🪑</div>`}
                <div class="le-make-product-code">${escapeHtml(p.product_code || 'CODE')}</div>
                <div class="le-make-product-name">${escapeHtml(p.product_name)}</div>
                
                <div style="font-size: 0.78rem; color: var(--le-color-muted); margin-top: 6px;">
                  ${(p.specifications || []).length} Specifications • ${(p.sizes || []).length} Standard Sizes
                </div>

                ${(p.product_drawing_url || p.blueprint_url) ? `
                  <div style="display:flex;flex-wrap:wrap;gap:7px;margin-top:10px;width:100%;">
                    ${p.product_drawing_url ? renderDrawingButton(p.product_drawing_url, 'Product Drawing') : ''}
                    ${p.blueprint_url ? renderDrawingButton(p.blueprint_url, 'Production Blueprint') : ''}
                  </div>` : ''}

                <div style="margin-top: 14px; display: flex; gap: 8px; width: 100%;">
                  <button class="le-make-btn le-make-btn-secondary le-make-btn-sm" style="flex: 1;" onclick="window.LE_MAKE.openHistoryModal(${JSON.stringify(p).replace(/"/g, '&quot;')})">
                    📊 Order History
                  </button>
                  <button class="le-make-btn le-make-btn-primary le-make-btn-sm" style="flex: 1;" onclick="window.LE_MAKE.handleSelectProductAndOrder(${p.id})">
                    ➕ Order
                  </button>
                </div>
              </div>
            `).join('')}
          </div>
        `}
      </div>
    `;
  }

  function renderDrawingButton(url, label) {
    const action = `window.LE_MAKE.openDrawingModal(${JSON.stringify(resolveMediaUrl(String(url)))}, ${JSON.stringify(String(label))})`;
    return `<button type="button" class="le-make-btn le-make-btn-secondary le-make-btn-sm" onclick="${escapeHtml(action)}" style="flex:1;">📐 View ${escapeHtml(label)}</button>`;
  }

  let activeCadViewer = null;
  function closeDrawingModal() {
    if (activeCadViewer) { activeCadViewer.destroy(); activeCadViewer = null; }
    document.getElementById('le-make-drawing-modal')?.remove();
  }

  async function openDrawingModal(url, label) {
    closeDrawingModal();
    const cleanUrl = String(url || '');
    if (!cleanUrl) return;
    const ext = (() => { try { return new URL(cleanUrl, window.location.href).pathname.split('.').pop().toLowerCase(); } catch (_) { return cleanUrl.split('?')[0].split('.').pop().toLowerCase(); } })();
    const modal = document.createElement('div');
    modal.id = 'le-make-drawing-modal';
    modal.style.cssText = 'position:fixed;inset:0;z-index:100000;background:rgba(8,12,20,.78);display:grid;place-items:center;padding:16px;';
    const viewerId = 'le-make-cad-canvas-' + Math.random().toString(36).slice(2);
    modal.innerHTML = `<div style="width:min(1120px,96vw);height:min(760px,92vh);background:#fff;border-radius:12px;overflow:hidden;display:flex;flex-direction:column;box-shadow:0 20px 60px rgba(0,0,0,.35);">
      <header style="display:flex;align-items:center;gap:10px;padding:12px 16px;border-bottom:1px solid #e5e7eb;"><strong style="flex:1;">${escapeHtml(label)}</strong><a href="${escapeHtml(cleanUrl)}" download style="color:#334155;">Download file</a><button type="button" aria-label="Close" style="border:0;background:none;font-size:22px;cursor:pointer;">×</button></header>
      <div id="${viewerId}" style="position:relative;flex:1;min-height:0;background:#f4f5f7;"></div></div>`;
    modal.addEventListener('click', event => { if (event.target === modal || event.target.closest('header button')) closeDrawingModal(); });
    document.body.appendChild(modal);
    const canvas = modal.querySelector('#' + viewerId);
    if (ext === 'dxf') {
      const waiting = document.createElement('div');
      waiting.textContent = 'Loading CAD drawing…';
      waiting.style.cssText = 'position:absolute;inset:0;display:grid;place-items:center;background:rgba(255,255,255,.75);z-index:2;';
      canvas.appendChild(waiting);
      try {
        if (!window.LEMakeCadViewer?.mount) throw new Error('CAD preview is still loading. Please try again.');
        activeCadViewer = await window.LEMakeCadViewer.mount(canvas, cleanUrl);
        waiting.remove();
      } catch (error) {
        waiting.textContent = (error && error.message) ? error.message : 'Could not preview this DXF. Use Download file to inspect it.';
      }
    } else if (ext === 'pdf') {
      canvas.innerHTML = `<iframe title="${escapeHtml(label)}" src="${escapeHtml(cleanUrl)}" style="width:100%;height:100%;border:0;"></iframe>`;
    } else if (['png','jpg','jpeg','webp','gif','bmp'].includes(ext)) {
      canvas.innerHTML = `<img alt="${escapeHtml(label)}" src="${escapeHtml(cleanUrl)}" style="width:100%;height:100%;object-fit:contain;">`;
    } else {
      canvas.innerHTML = `<div style="padding:24px;color:#334155;">Preview is available for DXF, PDF, and image drawings. DWG files can be downloaded here; an inline DWG decoder needs a separate license for this proprietary software.</div>`;
    }
  }

  function renderApprovalBadge(status, version = 1) {
    if (status === 'modification_pending_approval') {
      return `<span class="le-make-badge le-make-badge-action-required">⚠️ Review v${version}</span>`;
    }
    if (status === 'priced') {
      return `<span class="le-make-badge le-make-badge-pending-pricing">💰 Priced (v${version})</span>`;
    }
    if (status === 'sales_approved' || status === 'approved') {
      return `<span class="le-make-badge le-make-badge-approved">✔ Approved (v${version})</span>`;
    }
    if (status === 'rejected') {
      return `<span class="le-make-badge le-make-badge-rejected">✖ Revision Req.</span>`;
    }
    return `<span class="le-make-badge le-make-badge-pending-pricing">Pending Review</span>`;
  }

  function renderCreateOrderView() {
    const user = state.user || {};

    return `
      <div class="le-make-panel">
        <h3 class="le-make-title" style="margin: 0 0 1.25rem; font-size: 1.35rem; border-bottom: 1px solid var(--le-color-border); padding-bottom: 12px;">
          Create Customized Furniture Order
        </h3>

        <!-- ── 1. CUSTOMER & DELIVERY LOGISTICS ── -->
        <div style="margin-bottom: 2rem;">
          <h4 class="le-make-section-title">1. Customer &amp; Delivery Logistics</h4>
          <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 14px;">
            <div class="le-make-form-group">
              <label class="le-make-label">Reference Bill Number * <span style="color: var(--le-danger);">(Mandatory)</span></label>
              <input type="text" class="le-make-input" placeholder="e.g. BILL-2026-0891"
                value="${escapeHtml(state.customer.referenceBillNo || '')}"
                oninput="window.LE_MAKE.state.customer.referenceBillNo = this.value" required />
              <div style="font-size: 0.72rem; color: var(--le-color-muted); margin-top: 2px;">Official reference bill number for this order.</div>
            </div>

            <div class="le-make-form-group">
              <label class="le-make-label">Customer Name *</label>
              <input type="text" class="le-make-input" placeholder="e.g. John Doe / Prime Ltd"
                value="${escapeHtml(state.customer.name)}" oninput="window.LE_MAKE.state.customer.name = this.value" required />
            </div>

            <div class="le-make-form-group">
              <label class="le-make-label">Customer Phone (Optional)</label>
              <input type="text" class="le-make-input" placeholder="e.g. +880 1700 000000 (Optional)"
                value="${escapeHtml(state.customer.phone)}" oninput="window.LE_MAKE.state.customer.phone = this.value" />
            </div>

            <div class="le-make-form-group">
              <label class="le-make-label">Customer Email</label>
              <input type="email" class="le-make-input" placeholder="e.g. client@example.com"
                value="${escapeHtml(state.customer.email)}" oninput="window.LE_MAKE.state.customer.email = this.value" />
            </div>

            <div class="le-make-form-group">
              <label class="le-make-label">Receiver Name (If different from customer)</label>
              <input type="text" class="le-make-input" placeholder="e.g. Site Supervisor"
                value="${escapeHtml(state.customer.receiverName)}" oninput="window.LE_MAKE.state.customer.receiverName = this.value" />
            </div>

            <div class="le-make-form-group">
              <label class="le-make-label">Receiver Phone</label>
              <input type="text" class="le-make-input" placeholder="e.g. +880 1800 000000"
                value="${escapeHtml(state.customer.receiverPhone)}" oninput="window.LE_MAKE.state.customer.receiverPhone = this.value" />
            </div>

            <!-- Full Shipping Address -->
            <div class="le-make-form-group" style="grid-column: 1 / -1;">
              <label class="le-make-label">Full Shipping / Delivery Address</label>
              <textarea class="le-make-textarea" rows="2" placeholder="House, Road, Block, Area..."
                oninput="window.LE_MAKE.state.customer.address = this.value">${escapeHtml(state.customer.address)}</textarea>
            </div>

            <!-- Landmark DIRECTLY BELOW Shipping Address -->
            <div class="le-make-form-group" style="grid-column: 1 / -1;">
              <label class="le-make-label" style="color: var(--le-accent);">📍 Location Landmark</label>
              <input type="text" class="le-make-input le-make-landmark-input" placeholder="e.g. Near City Center Gate 3 / Behind Police Box"
                value="${escapeHtml(state.customer.landmark)}" oninput="window.LE_MAKE.state.customer.landmark = this.value" />
              <div style="font-size: 0.75rem; color: var(--le-color-muted); margin-top: 4px;">Prominent landmark used for courier dispatch and delivery logistics routing.</div>
            </div>
          </div>
        </div>

        <!-- ── 2. PRODUCT CATALOG SELECTION (ITEM BUILDER) ── -->
        <div class="le-make-subpanel" style="margin-bottom: 2rem;">
          <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 14px;">
            <h4 class="le-make-section-title" style="margin: 0;">2. Select &amp; Customize Products</h4>
            <button type="button" class="le-make-btn le-make-btn-secondary le-make-btn-sm" onclick="window.LE_MAKE.toggleCustomItemMode()">
              ${state.isCustomItemMode ? '← Switch to Catalog Products' : '+ Add Non-Catalog Custom Item'}
            </button>
          </div>

          ${!state.isCustomItemMode ? `
            <!-- Catalog Mode -->
            <div>
              <!-- Dedicated Catalog Product Selector Dropdown & Filter -->
              <div class="le-make-product-selector-box">
                <div style="display: flex; flex-direction: column; gap: 10px;">
                  <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;">
                    <label class="le-make-label" style="margin: 0; font-weight: 700; color: var(--le-color-dark);">
                      Select Product from Catalog:
                    </label>
                    <span style="font-size: 0.78rem; color: var(--le-color-muted);">
                      ${state.products.length} Products Available ${state.nasOnline === false ? '• <span class="le-make-media-offline-badge">Cloud Text Backup Active</span>' : ''}
                    </span>
                  </div>

                  <div style="display: grid; grid-template-columns: 2fr 1fr; gap: 10px;">
                    <div>
                      <select class="le-make-select" onchange="if (this.value) window.LE_MAKE.handleProductCardClick(Number(this.value))">
                        <option value="">-- Choose a Catalog Product (${state.products.length} loaded) --</option>
                        ${(state.catalogSearch ? state.products.filter(p => matchProductSearch(p, state.catalogSearch)) : state.products).map(p => `
                          <option value="${p.id}" ${state.selectedProduct?.id === p.id ? 'selected' : ''}>
                            ${escapeHtml(p.product_code || 'CODE')} - ${escapeHtml(p.product_name)}
                          </option>
                        `).join('')}
                      </select>
                    </div>
                    <div>
                      <input type="text" class="le-make-input" placeholder="Filter catalog..."
                        value="${escapeHtml(state.catalogSearch || '')}"
                        oninput="window.LE_MAKE.handleCatalogSearch(this.value)" />
                    </div>
                  </div>
                </div>
              </div>

              ${state.products.length === 0 ? `
                <div style="text-align: center; padding: 2rem; background: #fffaf0; border: 1px dashed #d97706; border-radius: var(--le-radius-sm); margin-bottom: 1rem;">
                  <div style="font-size: 1.8rem; margin-bottom: 6px;">📂</div>
                  <div style="font-weight: 700; color: #92400e; font-size: 1rem; margin-bottom: 4px;">
                    No Catalog Products Found
                  </div>
                  <div style="color: #78350f; font-size: 0.85rem; max-width: 500px; margin: 0 auto 14px;">
                    You can use "+ Add Non-Catalog Custom Item" above to specify your furniture directly, or click below to refresh.
                  </div>
                  <div style="display: flex; gap: 8px; justify-content: center;">
                    <button type="button" class="le-make-btn le-make-btn-primary le-make-btn-sm" onclick="window.LE_MAKE.fetchData()">
                      🔄 Refresh Products
                    </button>
                    <button type="button" class="le-make-btn le-make-btn-secondary le-make-btn-sm" onclick="window.LE_MAKE.toggleCustomItemMode()">
                      + Add Non-Catalog Custom Item
                    </button>
                  </div>
                </div>
              ` : (() => {
                const matched = state.catalogSearch
                  ? state.products.filter(p => matchProductSearch(p, state.catalogSearch))
                  : state.products;
                const displayed = matched.slice(0, 3);

                if (matched.length === 0) {
                  return `
                    <div style="text-align: center; padding: 1.75rem; background: #fffaf0; border: 1px dashed #d97706; border-radius: var(--le-radius-sm); margin-bottom: 1rem;">
                      <div style="font-size: 1.5rem; margin-bottom: 4px;">🔍</div>
                      <div style="font-weight: 700; color: #92400e; font-size: 0.95rem; margin-bottom: 2px;">
                        No Catalog Products Found
                      </div>
                      <div style="color: #78350f; font-size: 0.8rem;">
                        No models matched "${escapeHtml(state.catalogSearch)}". Use "+ Add Non-Catalog Custom Item" or try another keyword.
                      </div>
                    </div>
                  `;
                }

                return `
                  <div style="display: flex; justify-content: space-between; align-items: center; margin: 6px 0 10px; font-size: 0.8rem; color: var(--le-color-muted);">
                    <span>
                      ${search ? `🔍 Found <strong>${matched.length}</strong> matching product${matched.length === 1 ? '' : 's'} — displaying <strong>${displayed.length}</strong>:` : `Showing <strong>${displayed.length}</strong> of ${state.products.length} products (use search above to find other items):`}
                    </span>
                    <span style="font-size: 0.74rem; color: var(--le-accent); font-weight: 700;">(At max 3 shown)</span>
                  </div>

                  <div class="le-make-product-grid">
                    ${displayed.map(p => `
                      <div class="le-make-product-card ${state.selectedProduct?.id === p.id ? 'selected' : ''}" onclick="window.LE_MAKE.handleProductCardClick(${p.id})">
                        <div class="le-make-product-img-wrapper" style="position:relative; overflow:hidden; border-radius: var(--le-radius-sm); height: 160px; background: #f1f5f9; display: flex; align-items: center; justify-content: center;">
                          ${p.main_image ? `
                            <img src="${escapeHtml(resolveMediaUrl(p.main_image))}" class="le-make-product-img" alt="${escapeHtml(p.product_name)}" style="width:100%; height:100%; object-fit:cover;"
                              onerror="this.style.display='none'; if (this.nextElementSibling) this.nextElementSibling.style.display='flex';" />
                            <div class="le-make-img-fallback" style="display:none; width:100%; height:100%; align-items:center; justify-content:center; flex-direction:column; background: #f8fafc; color: #64748b; font-size: 0.78rem; text-align:center; padding: 8px;">
                              <span style="font-size: 1.5rem; margin-bottom: 4px;">🪑</span>
                              <span style="font-weight: 600; color: #475569;">${escapeHtml(p.product_name)}</span>
                              <span style="font-size: 0.7rem; color: #94a3b8; margin-top: 2px;">Image Preview Unavailable</span>
                            </div>
                          ` : `
                            <div style="display:flex; flex-direction:column; align-items:center; justify-content:center; color:#94a3b8;">
                              <span style="font-size: 2rem;">🪑</span>
                              <span style="font-size: 0.72rem; margin-top: 4px;">No Photo</span>
                            </div>
                          `}
                        </div>
                        <div class="le-make-product-code">${escapeHtml(p.product_code || 'CODE')}</div>
                        <div class="le-make-product-name">${escapeHtml(p.product_name)}</div>
                        <div style="font-size: 0.78rem; color: var(--le-text-secondary); margin-top: auto;">
                          ${(p.specifications || []).length} Specs Available
                        </div>
                      </div>
                    `).join('')}
                  </div>
                `;
              })()}

              <!-- Product Configuration Form -->
              ${state.selectedProduct ? `
                <div style="background: #ffffff; border: 1px solid var(--le-border); border-radius: var(--le-radius-sm); padding: 1.25rem; margin-top: 1rem;">
                  <h5 style="margin: 0 0 12px; font-size: 0.9rem; font-weight: 800;">
                    Configuring: ${escapeHtml(state.selectedProduct.product_name)}
                  </h5>

                  <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; margin-bottom: 12px;">
                    <!-- Specification / Custom Spec -->
                    <div>
                      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
                        <label class="le-make-label" style="margin: 0;">Specification / Model</label>
                        <button type="button" class="le-make-btn le-make-btn-secondary le-make-btn-sm" style="padding: 2px 8px; font-size: 0.72rem;" onclick="window.LE_MAKE.toggleCustomSpec()">
                          ${state.isCustomSpec ? '← Standard Specs' : '+ Custom Spec'}
                        </button>
                      </div>

                      ${!state.isCustomSpec ? `
                        <select class="le-make-select" onchange="window.LE_MAKE.handleSpecChange(Number(this.value))">
                          ${(state.selectedProduct.specifications || []).map(s => `
                            <option value="${s.id}" ${state.selectedSpec?.id === s.id ? 'selected' : ''}>
                              ${escapeHtml(s.spec_name)} ${s.spec_code ? `(${s.spec_code})` : ''}
                            </option>
                          `).join('')}
                        </select>
                      ` : `
                        <div style="background: rgba(249,115,22,0.06); border: 1px dashed var(--le-accent); border-radius: 6px; padding: 8px;">
                          <div style="font-size: 0.75rem; font-weight: 800; color: var(--le-accent); margin-bottom: 4px;">
                            ✨ Custom Specification
                          </div>
                          <input type="text" class="le-make-input" placeholder="e.g. 6-leg executive frame, cable tray"
                            value="${escapeHtml(state.customSpecName || '')}"
                            oninput="window.LE_MAKE.state.customSpecName = this.value" />
                        </div>
                      `}
                    </div>

                    <!-- Dimensions / Custom Size -->
                    <div>
                      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
                        <label class="le-make-label" style="margin: 0;">Size / Dimensions</label>
                        <button type="button" class="le-make-btn le-make-btn-secondary le-make-btn-sm" style="padding: 2px 8px; font-size: 0.72rem;" onclick="window.LE_MAKE.toggleCustomSize()">
                          ${state.isCustomSize ? '← Standard' : '+ Custom Size'}
                        </button>
                      </div>

                      ${!state.isCustomSize ? `
                        <select class="le-make-select" onchange="window.LE_MAKE.handleSizeChange(Number(this.value))">
                          ${((state.selectedProduct.sizes && state.selectedProduct.sizes.length > 0) ? state.selectedProduct.sizes : (state.selectedSpec?.sizes || [])).map(sz => {
                            const label = sz.size_label
                                ? `${sz.size_label} (${sz.diameter ? `Ø ${sz.diameter} ${sz.unit || 'mm'}` : `${sz.length}x${sz.width}x${sz.height} ${sz.unit || 'mm'}`})`
                                : (sz.diameter
                                  ? `Ø ${sz.diameter} x ${sz.height || '—'} ${sz.unit || 'mm'} (Round)`
                                  : `${sz.length || '—'} x ${sz.width || '—'} x ${sz.height || '—'} ${sz.unit || 'mm'}`);
                            return `<option value="${sz.id}" ${state.selectedSize?.id === sz.id ? 'selected' : ''}>${escapeHtml(label)}</option>`;
                          }).join('')}
                        </select>
                      ` : `
                        <div style="background: rgba(249,115,22,0.06); border: 1px dashed var(--le-accent); border-radius: 6px; padding: 8px;">
                          <div style="font-size: 0.75rem; font-weight: 800; color: var(--le-accent); margin-bottom: 6px;">
                            ✨ Custom Size Entry
                          </div>
                          <div style="display: grid; grid-template-columns: 1fr 1fr 1fr 70px; gap: 4px;">
                            <input type="text" class="le-make-input" style="padding: 6px;" placeholder="Length (L)" value="${escapeHtml(state.customLength)}" oninput="window.LE_MAKE.state.customLength = this.value" />
                            <input type="text" class="le-make-input" style="padding: 6px;" placeholder="Width (W)" value="${escapeHtml(state.customWidth)}" oninput="window.LE_MAKE.state.customWidth = this.value" />
                            <input type="text" class="le-make-input" style="padding: 6px;" placeholder="Height (H)" value="${escapeHtml(state.customHeight)}" oninput="window.LE_MAKE.state.customHeight = this.value" />
                            <select class="le-make-select" style="padding: 6px;" onchange="window.LE_MAKE.state.customUnit = this.value">
                              <option value="mm">mm</option>
                              <option value="inch">in</option>
                              <option value="cm">cm</option>
                              <option value="feet">ft</option>
                            </select>
                          </div>
                        </div>
                      `}
                    </div>

                    <!-- Color & Finish / Custom Color -->
                    <div>
                      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
                        <label class="le-make-label" style="margin: 0;">Color / Finish</label>
                        <button type="button" class="le-make-btn le-make-btn-secondary le-make-btn-sm" style="padding: 2px 8px; font-size: 0.72rem;" onclick="window.LE_MAKE.toggleCustomColor()">
                          ${state.isCustomColor ? '← Standard Colors' : '+ Custom Color'}
                        </button>
                      </div>

                      ${!state.isCustomColor ? (() => {
                        const availableColors = (state.selectedProduct.colors && state.selectedProduct.colors.length > 0)
                          ? state.selectedProduct.colors
                          : (state.selectedSpec?.colors || []);

                        if (availableColors.length === 0) {
                          return `<div style="font-size: 0.78rem; color: var(--le-color-muted); padding: 6px 0;">No predefined colors. Click "+ Custom Color" to specify.</div>`;
                        }

                        return `
                          <!-- Visual Color Dots with Color Name -->
                          <div style="display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 6px;">
                            ${availableColors.map(cl => {
                              const isSel = state.selectedColor?.id === cl.id;
                              const dotColor = cl.color_code || '#cccccc';
                              return `
                                <button type="button" 
                                  onclick="window.LE_MAKE.handleColorChange(${cl.id})"
                                  style="display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 14px; border: ${isSel ? '2px solid var(--le-accent)' : '1px solid var(--le-color-border)'}; background: ${isSel ? 'rgba(255,106,0,0.08)' : '#ffffff'}; cursor: pointer; font-size: 0.78rem; font-weight: ${isSel ? '700' : '500'}; color: var(--le-color-dark);">
                                  <span style="display: inline-block; width: 12px; height: 12px; border-radius: 50%; background-color: ${escapeHtml(dotColor)}; border: 1px solid rgba(0,0,0,0.2); box-shadow: 0 1px 2px rgba(0,0,0,0.08); flex-shrink: 0;"></span>
                                  <span>${escapeHtml(cl.color_name)}</span>
                                </button>
                              `;
                            }).join('')}
                          </div>
                          <select class="le-make-select" onchange="window.LE_MAKE.handleColorChange(Number(this.value))">
                            ${availableColors.map(cl => `
                              <option value="${cl.id}" ${state.selectedColor?.id === cl.id ? 'selected' : ''}>
                                ${escapeHtml(cl.color_name)} ${cl.color_code ? `(${cl.color_code})` : ''}
                              </option>
                            `).join('')}
                          </select>
                        `;
                      })() : `
                        <!-- Custom Color Input (Name Only, No Color Code) -->
                        <div style="background: rgba(249,115,22,0.06); border: 1px dashed var(--le-accent); border-radius: 6px; padding: 8px;">
                          <div style="font-size: 0.75rem; font-weight: 800; color: var(--le-accent); margin-bottom: 4px;">
                            🎨 Custom Color (Enter Color Name)
                          </div>
                          <input type="text" class="le-make-input" placeholder="e.g. Royal Navy Blue / Smoked Walnut"
                            value="${escapeHtml(state.customColorName || '')}"
                            oninput="window.LE_MAKE.state.customColorName = this.value" />
                        </div>
                      `}
                    </div>

                    <!-- Cost & Sale Price inputs -->
                    ${user.canViewCost ? `
                    <div>
                      <label class="le-make-label">Cost Price (BDT ৳)</label>
                      <input type="number" min="0" class="le-make-input" placeholder="e.g. 15000"
                        value="${escapeHtml(state.itemCostPrice)}" oninput="window.LE_MAKE.state.itemCostPrice = this.value"
                        ${!user.canEditCost ? 'disabled' : ''} />
                    </div>
                    ` : ''}

                    <div>
                      <label class="le-make-label">Sale Price (BDT ৳) ${user.canEditSale ? '' : '(Designer Set)'}</label>
                      <input type="number" min="0" class="le-make-input" placeholder="${user.canEditSale ? 'e.g. 22000' : '🔒 Set upon designer review'}"
                        value="${escapeHtml(state.itemSalePrice)}" oninput="window.LE_MAKE.state.itemSalePrice = this.value"
                        ${!user.canEditSale ? 'disabled' : ''} />
                    </div>

                    <!-- Line Item Discount -->
                    <div>
                      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
                        <label class="le-make-label" style="margin: 0;">Line Discount</label>
                        ${(state.selectedProduct && (state.selectedProduct.max_discount_percent || state.selectedProduct.max_discount_amount)) ? `
                          <span style="font-size: 0.72rem; padding: 1px 6px; border-radius: 4px; background: rgba(16, 185, 129, 0.1); color: #059669; font-weight: 700;">
                            Max: ${state.selectedProduct.max_discount_percent ? `${state.selectedProduct.max_discount_percent}%` : `৳${state.selectedProduct.max_discount_amount}`}
                          </span>
                        ` : ''}
                      </div>
                      <div style="display: grid; grid-template-columns: 75px 1fr; gap: 6px;">
                        <select class="le-make-select" style="padding: 6px;" onchange="window.LE_MAKE.state.itemDiscountType = this.value; window.LE_MAKE.render();">
                          <option value="percent" ${state.itemDiscountType === 'percent' ? 'selected' : ''}>%</option>
                          <option value="amount" ${state.itemDiscountType === 'amount' ? 'selected' : ''}>৳</option>
                        </select>
                        <input type="number" min="0" class="le-make-input" placeholder="${state.itemDiscountType === 'percent' ? 'e.g. 10' : 'e.g. 2000'}"
                          value="${escapeHtml(state.itemDiscountValue)}"
                          oninput="window.LE_MAKE.state.itemDiscountValue = this.value" />
                      </div>
                    </div>

                    <!-- Quantity -->
                    <div>
                      <label class="le-make-label">Quantity</label>
                      <input type="number" min="1" class="le-make-input" value="${state.itemQty}"
                        oninput="window.LE_MAKE.state.itemQty = Number(this.value)" />
                    </div>
                  </div>

                  <!-- Remarks Input -->
                  <div style="margin-bottom: 12px;">
                    <label class="le-make-label">Remarks</label>
                    <input type="text" class="le-make-input" placeholder="e.g. Reinforced base, matte varnish, cable grommet"
                      value="${escapeHtml(state.itemNotes)}" oninput="window.LE_MAKE.state.itemNotes = this.value" />
                  </div>

                  <!-- Item-Level Technical Drawing / Photo Attachment -->
                  <div style="margin-bottom: 14px; padding: 12px; background: #f8fafc; border: 1px dashed var(--le-color-border); border-radius: 6px;">
                    <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;">
                      <div>
                        <label class="le-make-label" style="margin: 0; font-weight: 700;">
                          📎 Technical Drawing / Sketch / Photo for this Item <span style="font-weight: 400; color: var(--le-color-muted);">(Optional)</span>
                        </label>
                        <div style="font-size: 0.73rem; color: var(--le-color-muted); margin-top: 2px;">
                          Capture photo via camera or browse local image/blueprint (PDF, DWG, PNG, JPG).
                        </div>
                      </div>

                      <div style="display: flex; align-items: center; gap: 8px;">
                        <label class="le-make-btn le-make-btn-secondary le-make-btn-sm" style="cursor: pointer; display: inline-flex; align-items: center; gap: 4px; margin: 0;">
                          📷 Capture Photo
                          <input type="file" accept="image/*" capture="environment" style="display: none;"
                            onchange="window.LE_MAKE.handleItemFileSelected(event)" ${state.itemUploadingFile ? 'disabled' : ''} />
                        </label>

                        <label class="le-make-btn le-make-btn-secondary le-make-btn-sm" style="cursor: pointer; display: inline-flex; align-items: center; gap: 4px; margin: 0;">
                          📁 Browse Storage
                          <input type="file" accept="image/*,.pdf,.dwg,.dxf,.step,.stp,.iges,.igs,.skp,.stl,.obj" style="display: none;"
                            onchange="window.LE_MAKE.handleItemFileSelected(event)" ${state.itemUploadingFile ? 'disabled' : ''} />
                        </label>
                      </div>
                    </div>

                    ${state.itemUploadingFile ? `
                      <div style="font-size: 0.78rem; color: var(--le-accent); font-weight: 600; margin-top: 8px;">
                        ⏳ Uploading attachment...
                      </div>
                    ` : ''}

                    ${state.itemAttachedFile ? `
                      <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 8px; padding: 6px 10px; background: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 6px; font-size: 0.78rem;">
                        <div style="display: flex; align-items: center; gap: 8px;">
                          ${state.itemAttachedFile.file_url && state.itemAttachedFile.file_url.match(/\.(jpg|jpeg|png|webp|gif)$/i) ? `
                            <a href="${escapeHtml(resolveMediaUrl(state.itemAttachedFile.file_url))}" target="_blank" rel="noopener noreferrer">
                              <img src="${escapeHtml(resolveMediaUrl(state.itemAttachedFile.file_url))}" style="width: 32px; height: 32px; object-fit: cover; border-radius: 4px; border: 1px solid #10b981;" alt="Preview" />
                            </a>
                          ` : '<span style="font-size: 1.2rem;">📐</span>'}
                          <div>
                            <span style="color: #065f46; font-weight: 700;">${escapeHtml(state.itemAttachedFile.file_name)}</span>
                            <span style="color: #047857; margin-left: 6px;">✓ Ready</span>
                          </div>
                        </div>
                        <button type="button" class="le-make-btn le-make-btn-sm" style="background: none; border: none; color: #dc2626; cursor: pointer; padding: 0 4px; font-weight: 700;" onclick="window.LE_MAKE.removeItemAttachedFile()">
                          ✕ Remove
                        </button>
                      </div>
                    ` : ''}
                  </div>

                  <div style="display: flex; justify-content: flex-end;">
                    <button type="button" class="le-make-btn le-make-btn-primary" onclick="window.LE_MAKE.handleAddToCart()">
                      ➕ Add Item to Order
                    </button>
                  </div>
                </div>
              ` : `
                <div style="text-align: center; padding: 1.5rem; color: var(--le-text-secondary); font-size: 0.88rem;">
                  Select a product from the catalog above to configure custom dimensions, colors, and quantities.
                </div>
              `}
            </div>
          ` : `
            <!-- Non-Catalog Item Mode -->
            <div style="background: #ffffff; border: 1px solid var(--le-border); border-radius: var(--le-radius-sm); padding: 1.25rem;">
              <h5 style="margin: 0 0 12px; font-size: 0.9rem; font-weight: 800;">
                Custom / Non-Catalog Product Specifications
              </h5>

              <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; margin-bottom: 12px;">
                <div>
                  <label class="le-make-label">Custom Item Name *</label>
                  <input type="text" class="le-make-input" placeholder="e.g. Custom Executive Conference Table"
                    value="${escapeHtml(state.customItemName)}" oninput="window.LE_MAKE.state.customItemName = this.value" required />
                </div>

                <div>
                  <label class="le-make-label">Specifications &amp; Dimensions</label>
                  <input type="text" class="le-make-input" placeholder="e.g. 2400x1200x750mm, Black Oak"
                    value="${escapeHtml(state.customItemSpec)}" oninput="window.LE_MAKE.state.customItemSpec = this.value" />
                </div>

                ${user.canViewCost ? `
                <div>
                  <label class="le-make-label">Estimated Cost Price (BDT ৳)</label>
                  <input type="number" min="0" class="le-make-input" placeholder="e.g. 25000"
                    value="${escapeHtml(state.itemCostPrice)}" oninput="window.LE_MAKE.state.itemCostPrice = this.value"
                    ${!user.canEditCost ? 'disabled' : ''} />
                </div>
                ` : ''}

                <div>
                  <label class="le-make-label">Customer Sale Price (BDT ৳)</label>
                  <input type="number" min="0" class="le-make-input" placeholder="${(user.canEditSale || user.isSalesman) ? 'e.g. 35000' : '🔒 Set by Designer'}"
                    value="${escapeHtml(state.itemSalePrice)}" oninput="window.LE_MAKE.state.itemSalePrice = this.value"
                    ${(!user.canEditSale && !user.isSalesman) ? 'disabled' : ''} />
                </div>

                <div>
                  <label class="le-make-label">Quantity</label>
                  <input type="number" min="1" class="le-make-input" value="${state.itemQty}"
                    oninput="window.LE_MAKE.state.itemQty = Number(this.value)" />
                </div>
              </div>

              <!-- Remarks Input for Non-Catalog Item -->
              <div style="margin-bottom: 12px;">
                <label class="le-make-label">Remarks</label>
                <input type="text" class="le-make-input" placeholder="e.g. Client requested wire pass-through"
                  value="${escapeHtml(state.itemNotes)}" oninput="window.LE_MAKE.state.itemNotes = this.value" />
              </div>

              <!-- Item-Level Technical Drawing / Photo Attachment for Non-Catalog Item -->
              <div style="margin-bottom: 14px; padding: 12px; background: #f8fafc; border: 1px dashed var(--le-color-border); border-radius: 6px;">
                <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;">
                  <div>
                    <label class="le-make-label" style="margin: 0; font-weight: 700;">
                      📎 Technical Drawing / Sketch / Photo for this Item <span style="font-weight: 400; color: var(--le-color-muted);">(Optional)</span>
                    </label>
                    <div style="font-size: 0.73rem; color: var(--le-color-muted); margin-top: 2px;">
                      Capture photo via camera or browse local image/blueprint (PDF, DWG, PNG, JPG).
                    </div>
                  </div>

                  <div style="display: flex; align-items: center; gap: 8px;">
                    <label class="le-make-btn le-make-btn-secondary le-make-btn-sm" style="cursor: pointer; display: inline-flex; align-items: center; gap: 4px; margin: 0;">
                      📷 Capture Photo
                      <input type="file" accept="image/*" capture="environment" style="display: none;"
                        onchange="window.LE_MAKE.handleItemFileSelected(event)" ${state.itemUploadingFile ? 'disabled' : ''} />
                    </label>

                    <label class="le-make-btn le-make-btn-secondary le-make-btn-sm" style="cursor: pointer; display: inline-flex; align-items: center; gap: 4px; margin: 0;">
                      📁 Browse Storage
                      <input type="file" accept="image/*,.pdf,.dwg,.dxf,.step,.stp,.iges,.igs,.skp,.stl,.obj" style="display: none;"
                        onchange="window.LE_MAKE.handleItemFileSelected(event)" ${state.itemUploadingFile ? 'disabled' : ''} />
                    </label>
                  </div>
                </div>

                ${state.itemUploadingFile ? `
                  <div style="font-size: 0.78rem; color: var(--le-accent); font-weight: 600; margin-top: 8px;">
                    ⏳ Uploading attachment...
                  </div>
                ` : ''}

                ${state.itemAttachedFile ? `
                  <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 8px; padding: 6px 10px; background: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 6px; font-size: 0.78rem;">
                    <div style="display: flex; align-items: center; gap: 8px;">
                      ${state.itemAttachedFile.file_url && state.itemAttachedFile.file_url.match(/\.(jpg|jpeg|png|webp|gif)$/i) ? `
                        <a href="${escapeHtml(resolveMediaUrl(state.itemAttachedFile.file_url))}" target="_blank" rel="noopener noreferrer">
                          <img src="${escapeHtml(resolveMediaUrl(state.itemAttachedFile.file_url))}" style="width: 32px; height: 32px; object-fit: cover; border-radius: 4px; border: 1px solid #10b981;" alt="Preview" />
                        </a>
                      ` : '<span style="font-size: 1.2rem;">📐</span>'}
                      <div>
                        <span style="color: #065f46; font-weight: 700;">${escapeHtml(state.itemAttachedFile.file_name)}</span>
                        <span style="color: #047857; margin-left: 6px;">✓ Ready</span>
                      </div>
                    </div>
                    <button type="button" class="le-make-btn le-make-btn-sm" style="background: none; border: none; color: #dc2626; cursor: pointer; padding: 0 4px; font-weight: 700;" onclick="window.LE_MAKE.removeItemAttachedFile()">
                      ✕ Remove
                    </button>
                  </div>
                ` : ''}
              </div>

              <div style="display: flex; justify-content: flex-end;">
                <button type="button" class="le-make-btn le-make-btn-primary" onclick="window.LE_MAKE.handleAddToCart()">
                  ➕ Add Custom Item
                </button>
              </div>
            </div>
          `}

          <!-- Cart Items Table with Customized Badge and Drawing Link -->
          ${state.cart.length > 0 ? `
            <div style="margin-top: 1.5rem; background: #fff; border: 1px solid var(--le-border); border-radius: var(--le-radius-sm); padding: 1rem;">
              <h5 style="margin: 0 0 10px; font-size: 0.88rem; font-weight: 800; text-transform: uppercase;">
                Items Added to Order (${state.cart.length})
              </h5>
              <table class="le-make-table">
                <thead>
                  <tr>
                    <th>Product / Spec</th>
                    <th>Dimensions</th>
                    <th>Color</th>
                    <th style="text-align: center;">Qty</th>
                    ${user.canViewCost ? `<th style="text-align: right;">Cost (৳)</th>` : ''}
                    <th style="text-align: right;">Sale (৳)</th>
                    <th>Remarks</th>
                    <th>Attachment</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  ${state.cart.map(item => `
                    <tr style="${item.is_customized ? 'background: rgba(249,115,22,0.03);' : ''}">
                      <td>
                        <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                          <strong>${escapeHtml(item.product_name)}</strong>
                          ${item.is_customized ? `<span style="padding: 2px 6px; border-radius: 4px; background: rgba(249,115,22,0.15); color: var(--le-accent); border: 1px solid rgba(249,115,22,0.3); font-size: 0.7rem; font-weight: 800;">✨ Customized</span>` : ''}
                        </div>
                        ${item.spec_name ? `<div style="font-size:0.75rem;color:var(--le-text-secondary);">${escapeHtml(item.spec_name)}</div>` : ''}
                      </td>
                      <td style="${item.is_customized ? 'color: var(--le-accent); font-weight: 600;' : ''}">${escapeHtml(item.dimensions_text)}</td>
                      <td>
                        <div style="display: flex; align-items: center; gap: 6px;">
                          ${item.color_code ? `<span style="display: inline-block; width: 10px; height: 10px; border-radius: 50%; background-color: ${escapeHtml(item.color_code)}; border: 1px solid rgba(0,0,0,0.2);"></span>` : ''}
                          <span>${escapeHtml(item.color_name || '—')}</span>
                        </div>
                      </td>
                      <td style="text-align: center; font-weight: 700;">${item.quantity}</td>
                      ${user.canViewCost ? `<td style="text-align: right; font-weight: 600;">৳${Number(item.item_cost_price || 0).toLocaleString()}</td>` : ''}
                      <td style="text-align: right; font-weight: 600;">${item.item_sale_price ? `৳${Number(item.item_sale_price).toLocaleString()}` : '<span style="color:#94a3b8;font-style:italic;">Pending</span>'}</td>
                      <td style="font-size: 0.8rem; color: var(--le-text-secondary);">${escapeHtml(item.notes || '—')}</td>
                      <td>
                        ${item.technical_drawing_url ? `
                          <a href="${escapeHtml(resolveMediaUrl(item.technical_drawing_url))}" target="_blank" rel="noopener noreferrer" style="display: inline-flex; align-items: center; gap: 4px; color: var(--le-accent); font-weight: 700; font-size: 0.75rem; text-decoration: underline;">
                            📐 ${escapeHtml(item.technical_drawing_name || 'Drawing')}
                          </a>
                        ` : `<span style="color: var(--le-color-muted); font-size: 0.72rem; font-style: italic;">None</span>`}
                      </td>
                      <td style="text-align: right;">
                        <button class="le-make-btn le-make-btn-danger le-make-btn-sm" onclick="window.LE_MAKE.handleRemoveCartItem('${item._id}')">
                          Remove
                        </button>
                      </td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          ` : ''}
        </div>

        <!-- ── 3. ORDER LOGISTICS & DEADLINES ── -->
        <div style="margin-bottom: 2rem;">
          <h4 class="le-make-section-title">3. Order Logistics &amp; Deadlines</h4>
          <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 14px; margin-bottom: 14px;">
            <div class="le-make-form-group">
              <label class="le-make-label">Priority</label>
              <select class="le-make-select" onchange="window.LE_MAKE.state.customer.priority = this.value">
                <option value="Normal" ${state.customer.priority === 'Normal' ? 'selected' : ''}>Normal</option>
                <option value="High" ${state.customer.priority === 'High' ? 'selected' : ''}>High</option>
                <option value="Urgent" ${state.customer.priority === 'Urgent' ? 'selected' : ''}>Urgent</option>
                <option value="Low" ${state.customer.priority === 'Low' ? 'selected' : ''}>Low</option>
              </select>
            </div>

            <div class="le-make-form-group">
                <label class="le-make-label">Targeted Delivery Day * <span style="color: var(--le-danger);">(Working Days — Fridays Excluded)</span></label>
                <input type="number" min="1" max="365" class="le-make-input" placeholder="e.g. 15 (number of working days)"
                  value="${escapeHtml(state.customer.targetDeliveryDays || '')}"
                  oninput="window.LE_MAKE.handleDeliveryDaysChange(this.value)" required />
                <div style="font-size: 0.76rem; color: var(--le-accent); font-weight: 600; margin-top: 4px;">
                  ${state.customer.targetDeliveryDate ? `📅 Est. Delivery: ${new Date(state.customer.targetDeliveryDate + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'short', day: 'numeric' })} <span style="color: var(--le-color-muted); font-weight: 400;">(${state.customer.targetDeliveryDays} working days, Fridays excluded)</span>` : '💡 Enter the number of working days for turnaround. Fridays (weekend) are automatically excluded.'}
                </div>
              </div>

            <div class="le-make-form-group">
              <label class="le-make-label">Requested Delivery Date <span style="color: var(--le-color-muted);">(Optional)</span></label>
              <input type="date" class="le-make-input" value="${escapeHtml(state.customer.requestedDeliveryDate)}"
                oninput="window.LE_MAKE.state.customer.requestedDeliveryDate = this.value" />
            </div>
          </div>

          <!-- Special Instructions Textarea -->
          <div class="le-make-form-group" style="margin-bottom: 14px;">
            <label class="le-make-label">Special Instructions &amp; Production Notes</label>
            <textarea class="le-make-textarea" rows="2" placeholder="e.g. Special packaging, site lift delivery, handle finishes..."
              oninput="window.LE_MAKE.state.customer.instructions = this.value">${escapeHtml(state.customer.instructions || '')}</textarea>
          </div>
        </div>

        <!-- ── 4. ORDER ATTACHMENTS (INVOICES / QUOTATIONS / BILLS) ── -->
        <div class="le-make-subpanel" style="margin-bottom: 2rem;">
          <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 12px;">
            <div>
              <h4 class="le-make-section-title" style="margin: 0;">4. Order Invoices &amp; Supporting Documents</h4>
              <div style="font-size: 0.75rem; color: var(--le-color-muted); margin-top: 2px;">
                Attach customer invoices, bank vouchers, purchase orders, or design files (Multiple files supported).
              </div>
            </div>
            <label class="le-make-btn le-make-btn-secondary le-make-btn-sm" style="cursor: pointer; display: inline-flex; align-items: center; gap: 6px; margin: 0;">
              📁 Upload Invoices / Files
              <input type="file" multiple accept="image/*,.pdf,.doc,.docx,.xls,.xlsx" style="display: none;"
                onchange="window.LE_MAKE.handleUploadAttachment(event)" ${state.uploadingAttachment ? 'disabled' : ''} />
            </label>
          </div>

          ${state.uploadingAttachment ? `
            <div style="font-size: 0.8rem; color: var(--le-accent); font-weight: 600; padding: 8px 0;">
              ⏳ Uploading attachment(s)...
            </div>
          ` : ''}

          ${(state.orderAttachments && state.orderAttachments.length > 0) ? `
            <div style="display: flex; flex-direction: column; gap: 6px;">
              ${state.orderAttachments.map((att, idx) => `
                <div style="display: flex; align-items: center; justify-content: space-between; padding: 8px 12px; background: #ffffff; border: 1px solid var(--le-color-border); border-radius: 6px; font-size: 0.82rem;">
                  <div style="display: flex; align-items: center; gap: 8px; overflow: hidden;">
                    <span>📄</span>
                    <span style="font-weight: 600; color: var(--le-color-dark); text-overflow: ellipsis; overflow: hidden; white-space: nowrap;">${escapeHtml(att.name || att.url)}</span>
                    ${att.is_temp_offline ? '<span class="le-make-badge" style="background:#fef3c7;color:#92400e;">Offline</span>' : '<span style="color:#059669;font-weight:700;">✓ Ready</span>'}
                  </div>
                  <button type="button" class="le-make-btn le-make-btn-sm" style="color: #dc2626; background: none; border: none; cursor: pointer; font-weight: 700;"
                    onclick="window.LE_MAKE.handleRemoveAttachment(${idx})">
                    ✕ Remove
                  </button>
                </div>
              `).join('')}
            </div>
          ` : `
            <div style="padding: 16px; border: 1px dashed var(--le-color-border); border-radius: 6px; text-align: center; color: var(--le-color-muted); font-size: 0.82rem;">
              No invoices or documents attached yet. Click &quot;Upload Invoices / Files&quot; above to attach files.
            </div>
          `}
        </div>

        <!-- ── 5. FINANCIAL SUMMARY & PRODUCTION HOLD NOTICE ── -->
        ${(() => {
          const totalSalePrice = state.cart.reduce((sum, item) => sum + ((parseFloat(item.item_sale_price) || 0) * (item.quantity || 1)), 0);
          const moneyReceivedNum = state.moneyReceived !== '' && state.moneyReceived !== null && state.moneyReceived !== undefined
            ? Math.max(0, parseFloat(state.moneyReceived) || 0)
            : 0;
          const amountDue = totalSalePrice > 0 ? Math.max(0, Math.round((totalSalePrice - moneyReceivedNum + Number.EPSILON) * 100) / 100) : 0;
          const paymentStatus = totalSalePrice > 0 && amountDue <= 0 ? 'paid' : (moneyReceivedNum > 0 ? 'partial' : 'unpaid');
          const productionHold = amountDue > 0;

          return `
            <div class="le-make-panel" style="margin-bottom: 2rem; background: #fafafa; border: 1px solid var(--le-color-border); border-radius: var(--le-radius);">
              <h4 class="le-make-section-title" style="margin: 0 0 14px;">5. Payment &amp; Production Hold Summary</h4>

              <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 14px; margin-bottom: 16px;">
                <div style="background: #ffffff; padding: 12px 16px; border-radius: 8px; border: 1px solid var(--le-color-border);">
                  <div style="font-size: 0.75rem; color: var(--le-color-muted); text-transform: uppercase; font-weight: 700;">Total Sale Value</div>
                  <div style="font-size: 1.35rem; font-weight: 800; color: var(--le-color-dark); margin-top: 4px;">
                    ৳${totalSalePrice.toLocaleString()}
                  </div>
                  <div style="font-size: 0.72rem; color: var(--le-color-muted); margin-top: 2px;">${state.cart.length} item(s) in order</div>
                </div>

                <div style="background: #ffffff; padding: 12px 16px; border-radius: 8px; border: 1px solid var(--le-color-border);">
                  <div style="font-size: 0.75rem; color: var(--le-color-muted); text-transform: uppercase; font-weight: 700;">Money Received (Deposit)</div>
                  <div style="margin-top: 4px;">
                    <input type="number" min="0" max="${totalSalePrice}" class="le-make-input" placeholder="e.g. 10000"
                      value="${escapeHtml(state.moneyReceived)}"
                      oninput="window.LE_MAKE.state.moneyReceived = this.value; window.LE_MAKE.render();" />
                  </div>
                  <div style="font-size: 0.72rem; color: var(--le-color-muted); margin-top: 4px;">Advance payment collected from customer</div>
                </div>

                <div style="background: #ffffff; padding: 12px 16px; border-radius: 8px; border: 1px solid var(--le-color-border);">
                  <div style="font-size: 0.75rem; color: var(--le-color-muted); text-transform: uppercase; font-weight: 700;">Remaining Balance Due</div>
                  <div style="font-size: 1.35rem; font-weight: 800; color: ${amountDue > 0 ? '#b91c1c' : '#059669'}; margin-top: 4px;">
                    ৳${amountDue.toLocaleString()}
                  </div>
                  <div style="margin-top: 4px;">
                    ${paymentStatus === 'paid' ? '<span class="le-make-badge" style="background:#ecfdf5;color:#047857;border:1px solid #a7f3d0;font-weight:700;">PAID IN FULL</span>' : (paymentStatus === 'partial' ? '<span class="le-make-badge" style="background:#fffbeb;color:#b45309;border:1px solid #fde68a;font-weight:700;">PARTIAL PAYMENT</span>' : '<span class="le-make-badge" style="background:#fef2f2;color:#b91c1c;border:1px solid #fecaca;font-weight:700;">UNPAID</span>')}
                  </div>
                </div>
              </div>

              ${productionHold ? `
                <div style="display: flex; align-items: flex-start; gap: 12px; padding: 14px 16px; background: #fffbeb; border: 1px solid #fde68a; border-left: 5px solid #f59e0b; border-radius: 8px; color: #92400e; font-size: 0.85rem; line-height: 1.45;">
                  <span style="font-size: 1.5rem; line-height: 1;">⛔</span>
                  <div>
                    <strong style="color: #78350f; font-size: 0.9rem;">Production Hold Active Upon Creation</strong>
                    <div style="margin-top: 2px;">
                      This order has an unpaid balance of <strong>৳${amountDue.toLocaleString()}</strong>.
                      Production cannot advance past the Placed/Design stage until full payment is recorded or an Administrator grants an override approval.
                    </div>
                  </div>
                </div>
              ` : `
                <div style="display: flex; align-items: center; gap: 10px; padding: 12px 16px; background: #ecfdf5; border: 1px solid #a7f3d0; border-left: 5px solid #10b981; border-radius: 8px; color: #065f46; font-size: 0.85rem;">
                  <span style="font-size: 1.25rem;">✓</span>
                  <div>
                    <strong>Fully Paid &mdash; Clear for Production:</strong> No production hold will be applied to this order.
                  </div>
                </div>
              `}
            </div>
          `;
        })()}

        <!-- Submit Button -->
        <button id="le-make-submit-order-btn" class="le-make-btn le-make-btn-primary" style="width: 100%; padding: 14px; font-size: 1rem; font-weight: 700;" onclick="window.LE_MAKE.handleSubmitOrder(event)">
          Submit Production Order (${state.cart.length} Items)
        </button>
      </div>
    `;
  }

  function renderTrackOrdersView() {
    const filtered = state.statusFilter === 'All' 
      ? state.orders 
      : state.orders.filter(o => o.status === state.statusFilter);

    return `
      ${renderStats()}

      <div class="le-make-panel">
        
        <!-- Filter Tabs -->
        <div style="display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 1.5rem;">
          ${['All', 'Placed', 'Work in process', 'Production On Going', 'Primary QC', 'Color Ongoing (oven)', 'QC Final', 'Packaging', 'Ready to Ship', 'Delivered'].map(s => `
            <button class="le-make-btn ${state.statusFilter === s ? 'le-make-btn-primary' : 'le-make-btn-secondary'} le-make-btn-sm" onclick="window.LE_MAKE.setStatusFilter('${s}')">
              ${s}
            </button>
          `).join('')}
        </div>

        ${filtered.length === 0 ? `
          <div style="text-align: center; padding: 3rem; color: var(--le-color-muted);">
            No orders found matching the filter.
          </div>
        ` : `
          <div style="display: flex; flex-direction: column; gap: 14px;">
            ${filtered.map(o => `
              <div style="border: 1px solid ${o.approval_status === 'modification_pending_approval' ? 'rgba(255,106,0,0.4)' : 'var(--le-color-border)'}; border-radius: var(--le-radius); padding: 1.25rem; background: ${o.approval_status === 'modification_pending_approval' ? '#fffaf7' : '#ffffff'}; box-shadow: var(--le-shadow-subtle);">
                
                <div style="display: flex; justify-content: space-between; align-items: flex-start; flex-wrap: wrap; gap: 10px; margin-bottom: 8px;">
                  <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                    <span style="font-family: var(--le-font-mono); font-weight: 700; color: var(--le-accent); font-size: 0.95rem; margin-right: 4px;">${escapeHtml(o.order_number || `#${o.id}`)}</span>
                    <strong style="font-size: 1.05rem; font-family: var(--le-font-sans); color: var(--le-color-dark);">${escapeHtml(o.furniture_name)}</strong>
                    ${renderApprovalBadge(o.approval_status, o.current_version)}

                    <!-- Production Hold and Approval Badges -->
                    ${o.production_hold ? `
                      <span class="le-make-badge" style="background:#fef2f2;color:#991b1b;border:1px solid #fecaca;font-weight:700;font-size:0.72rem;padding:2px 8px;border-radius:12px;">
                        ⛔ HOLD ACTIVE
                      </span>
                    ` : ''}
                    ${o.admin_approval_status === 'pending' ? `
                      <span class="le-make-badge" style="background:#fffbeb;color:#b45309;border:1px solid #fde68a;font-weight:700;font-size:0.72rem;padding:2px 8px;border-radius:12px;">
                        ⏳ OVERRIDE PENDING
                      </span>
                    ` : (o.admin_approval_status === 'approved' ? `
                      <span class="le-make-badge" style="background:#ecfdf5;color:#047857;border:1px solid #a7f3d0;font-weight:700;font-size:0.72rem;padding:2px 8px;border-radius:12px;">
                        ✓ OVERRIDE APPROVED
                      </span>
                    ` : '')}

                    <!-- Payment Status Badge -->
                    ${o.payment_status === 'paid' ? `
                      <span class="le-make-badge" style="background:#ecfdf5;color:#047857;border:1px solid #a7f3d0;font-size:0.72rem;padding:2px 8px;border-radius:12px;">PAID</span>
                    ` : (o.payment_status === 'partial' ? `
                      <span class="le-make-badge" style="background:#fffbeb;color:#b45309;border:1px solid #fde68a;font-size:0.72rem;padding:2px 8px;border-radius:12px;">PARTIAL</span>
                    ` : `
                      <span class="le-make-badge" style="background:#fef2f2;color:#b91c1c;border:1px solid #fecaca;font-size:0.72rem;padding:2px 8px;border-radius:12px;">UNPAID</span>
                    `)}
                  </div>

                  <div style="display: flex; gap: 6px; flex-wrap: wrap; align-items: center;">
                    <!-- Record Payment Button -->
                    <button type="button" class="le-make-btn le-make-btn-sm" style="background: #10b981; color: #ffffff; border: none; display: inline-flex; align-items: center; gap: 4px;" onclick="window.LE_MAKE.openPaymentModal(${JSON.stringify(o).replace(/"/g, '&quot;')})">
                      💳 Pay
                    </button>

                    <!-- Payment Ledger Button -->
                    <button type="button" class="le-make-btn le-make-btn-secondary le-make-btn-sm" style="display: inline-flex; align-items: center; gap: 4px;" onclick="window.LE_MAKE.openViewPaymentsModal(${JSON.stringify(o).replace(/"/g, '&quot;')})">
                      📜 History
                    </button>

                    <!-- Hold Override Actions -->
                    ${(o.production_hold && o.admin_approval_status !== 'approved') ? `
                      ${o.admin_approval_status !== 'pending' ? `
                        <button type="button" class="le-make-btn le-make-btn-sm" style="background: #f59e0b; color: #ffffff; border: none;" onclick="window.LE_MAKE.openApprovalRequestModal(${JSON.stringify(o).replace(/"/g, '&quot;')})">
                          ✋ Request Override
                        </button>
                      ` : ''}
                      ${(state.user?.isAdmin) ? `
                        <button type="button" class="le-make-btn le-make-btn-sm" style="background: #8b5cf6; color: #ffffff; border: none;" onclick="window.LE_MAKE.openApprovalDecisionModal(${JSON.stringify(o).replace(/"/g, '&quot;')}, 'approved')">
                          ⚖️ Override
                        </button>
                      ` : ''}
                    ` : ''}

                    ${(o.approval_status === 'modification_pending_approval' || o.approval_status === 'priced') ? `
                      <button class="le-make-btn le-make-btn-primary le-make-btn-sm" onclick="window.LE_MAKE.openDiffModal(${JSON.stringify(o).replace(/"/g, '&quot;')})">
                        🔍 Review Version v${o.current_version} Diff &amp; Approve
                      </button>
                    ` : `
                      <button class="le-make-btn le-make-btn-secondary le-make-btn-sm" onclick="window.LE_MAKE.openDiffModal(${JSON.stringify(o).replace(/"/g, '&quot;')})">
                        Version History (v${o.current_version || 1})
                      </button>
                    `}
                    <button type="button" class="le-make-btn le-make-btn-secondary le-make-btn-sm" style="display: inline-flex; align-items: center; gap: 4px;" onclick="window.LE_MAKE.openOrderAttach(${o.id})">
                      📎 Attach
                    </button>
                    ${(state.user?.isAdmin || state.user?.isFactoryManager || state.user?.canUpdateProduction) ? `
                      <button type="button" class="le-make-btn le-make-btn-sm" style="background: #0284c7; color: #ffffff; border: none;" onclick="window.LE_MAKE.openStageUpdate(${JSON.stringify(o).replace(/"/g, '&quot;')})">
                        🏭 Update Stage
                      </button>
                    ` : ''}
                  </div>
                </div>

                <!-- Order Details Grid -->
                <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; font-size: 0.82rem; color: var(--le-color-muted); margin-bottom: 10px;">
                  <div>Customer: <strong style="color: var(--le-color-dark);">${escapeHtml(o.customer_name || '—')}</strong> (${escapeHtml(o.customer_phone || '')})</div>
                  <div>Landmark: <strong style="color: var(--le-accent);">📍 ${escapeHtml(o.location_landmark || 'None')}</strong></div>
                  <div>Ref Bill No: <strong style="color: var(--le-color-dark); font-family: var(--le-font-mono);">${escapeHtml(o.reference_bill_no || '—')}</strong></div>
                  <div>Target Delivery: <strong>${(o.target_delivery_date || o.delivery_date) ? new Date(o.target_delivery_date || o.delivery_date).toLocaleDateString() : 'TBD'}</strong> ${o.target_delivery_days ? `<span style="color: var(--le-accent); font-weight: 700;">(${o.target_delivery_days}d)</span>` : ''}</div>
                  <div>Sale Price: <strong style="color: var(--le-success);">${o.sale_price ? `৳${Number(o.sale_price).toLocaleString()}` : 'Pending Pricing'}</strong></div>
                  <div>Received: <strong style="color: #059669;">৳${Number(o.money_received || 0).toLocaleString()}</strong></div>
                  <div>Balance Due: <strong style="color: ${Number(o.amount_due || 0) > 0 ? '#b91c1c' : '#059669'};">৳${Number(o.amount_due || 0).toLocaleString()}</strong></div>
                  <div>Production Stage: <strong style="color: #0284c7;">${escapeHtml(o.status || 'Placed')}</strong></div>
                </div>

                <!-- Production Hold Lock Banner -->
                ${(o.production_hold && o.admin_approval_status !== 'approved') ? `
                  <div style="margin: 6px 0 10px; padding: 10px 14px; background: #fff1f2; border: 1px solid #fecdd3; border-left: 4px solid #e11d48; border-radius: 6px; color: #9f1239; font-size: 0.82rem; display: flex; align-items: center; gap: 10px;">
                    <span style="font-size: 1.25rem;">🔒</span>
                    <div>
                      <strong>Production Hold Active:</strong> Order has an outstanding balance of <strong>৳${Number(o.amount_due || 0).toLocaleString()}</strong>.
                      Production cannot advance past Placed/Design stage without 100% full payment or an Administrator Override Approval.
                    </div>
                  </div>
                ` : ''}

                <!-- Miniature Sequential Stage Stepper in Order Card -->
                <div style="display: flex; gap: 4px; overflow-x: auto; margin: 4px 0 10px; padding: 4px 0;">
                  ${PRODUCTION_STAGES.map((st, sIdx) => {
                    const oIdx = PRODUCTION_STAGES.indexOf(o.status);
                    const isDone = oIdx >= 0 && sIdx < oIdx;
                    const isCur = sIdx === oIdx;
                    return `
                      <div style="white-space: nowrap; font-size: 0.68rem; padding: 2px 7px; border-radius: 4px; ${isDone ? 'background: #dcfce7; color: #15803d; font-weight: 600;' : (isCur ? 'background: #0284c7; color: #ffffff; font-weight: 700;' : 'background: #f1f5f9; color: #94a3b8;')}">
                        ${isDone ? '✓' : (sIdx + 1)}. ${st}
                      </div>
                    `;
                  }).join('')}
                </div>

                <!-- Latest Production Stage Photo if present -->
                ${o.current_stage_photo ? `
                  <div style="display: flex; align-items: center; gap: 12px; margin-bottom: 10px; padding: 8px 12px; background: rgba(2, 132, 199, 0.05); border: 1px solid rgba(2, 132, 199, 0.18); border-radius: 8px;">
                    <a href="${escapeHtml(resolveMediaUrl(o.current_stage_photo))}" target="_blank" rel="noopener noreferrer" title="View Full Stage Photo">
                      <img src="${escapeHtml(resolveMediaUrl(o.current_stage_photo))}" class="le-make-stage-thumb" alt="Stage Photo" onerror="this.style.display='none'" />
                    </a>
                    <div style="font-size: 0.8rem; color: #0369a1;">
                      <div>Latest Progress Photo: <strong style="color: #0f172a;">${escapeHtml(o.status || 'In Production')}</strong></div>
                      ${o.factory_manager_name ? `<div style="font-size: 0.72rem; color: #64748b; margin-top: 2px;">Updated by: <strong>${escapeHtml(o.factory_manager_name)}</strong></div>` : ''}
                    </div>
                  </div>
                ` : ''}

                <!-- Order-Level File / Image Attachment Workbench (Designer, Admin, Salesman) -->
                ${(state.activeOrderAttachId === o.id) ? `
                  <div class="le-make-stage-card" style="border-left: 4px solid var(--le-accent); margin-bottom: 12px; background: #fffcf8;">
                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px;">
                      <div style="display: flex; align-items: center; gap: 8px;">
                        <span style="font-size: 1.25rem;">📎</span>
                        <h4 style="margin: 0; font-size: 1rem; color: var(--le-color-dark); font-family: var(--le-font-sans); font-weight: 700;">
                          Attach File / Image to Order ${escapeHtml(o.order_number || `#${o.id}`)}
                        </h4>
                      </div>
                      <button type="button" style="background:none; border:none; font-size: 16px; cursor:pointer; color: #64748b;" onclick="window.LE_MAKE.closeOrderAttach()">✕ Close</button>
                    </div>

                    ${state.orderAttachForm.error ? `
                      <div style="background: rgba(220,38,38,0.08); color: #dc2626; border: 1px solid rgba(220,38,38,0.25); border-radius: 6px; padding: 8px 12px; font-size: 0.82rem; margin-bottom: 12px;">
                        ${escapeHtml(state.orderAttachForm.error)}
                      </div>
                    ` : ''}

                    <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; margin-bottom: 12px;">
                      <div>
                        <label class="le-make-label" style="font-weight: 700;">Select Document or Snap Photo *</label>
                        <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                          <label class="le-make-btn le-make-btn-secondary le-make-btn-sm" style="cursor: pointer; display: inline-flex; align-items: center; gap: 4px; margin: 0;">
                            📷 Capture Photo
                            <input type="file" accept="image/*" capture="environment" style="display: none;"
                              onchange="window.LE_MAKE.handleOrderAttachFileSelected(event)" ${state.orderAttachForm.uploading ? 'disabled' : ''} />
                          </label>
                          <label class="le-make-btn le-make-btn-secondary le-make-btn-sm" style="cursor: pointer; display: inline-flex; align-items: center; gap: 4px; margin: 0;">
                            📁 Browse Storage
                            <input type="file" accept="image/*,.pdf,.dwg,.doc,.docx" style="display: none;"
                              onchange="window.LE_MAKE.handleOrderAttachFileSelected(event)" ${state.orderAttachForm.uploading ? 'disabled' : ''} />
                          </label>

                          ${state.orderAttachForm.uploading ? `
                            <span style="font-size: 0.78rem; color: var(--le-accent); font-weight: 600;">⏳ Uploading...</span>
                          ` : (state.orderAttachForm.fileUrl ? `
                            <span style="font-size: 0.78rem; color: var(--le-success); font-weight: 600;">✓ Ready (${escapeHtml(state.orderAttachForm.fileName || 'Attached')})</span>
                          ` : '')}
                        </div>
                        <div style="font-size: 0.72rem; color: var(--le-color-muted); margin-top: 4px;">
                          Available for Designer, Admin &amp; Salesman. Accepts PDF, DWG blueprints, PNG, JPG (max 20MB).
                        </div>
                      </div>

                      <div>
                        <label class="le-make-label" style="font-weight: 700;">Remarks / Description (Optional)</label>
                        <input type="text" class="le-make-input" placeholder="e.g. Approved shop drawing, customer fabric sample"
                          value="${escapeHtml(state.orderAttachForm.note || '')}"
                          oninput="window.LE_MAKE.state.orderAttachForm.note = this.value" />
                      </div>
                    </div>

                    <div style="display: flex; justify-content: flex-end; gap: 8px;">
                      <button type="button" class="le-make-btn le-make-btn-secondary le-make-btn-sm" onclick="window.LE_MAKE.closeOrderAttach()">
                        Cancel
                      </button>
                      <button type="button" class="le-make-btn le-make-btn-primary le-make-btn-sm"
                        onclick="window.LE_MAKE.handleOrderAttachSubmit(${o.id})" ${state.orderAttachForm.saving || state.orderAttachForm.uploading ? 'disabled' : ''}>
                        ${state.orderAttachForm.saving ? '⏳ Saving...' : '💾 Save Attachment to Order'}
                      </button>
                    </div>
                  </div>
                ` : ''}

                <!-- Order Attachments & Files Gallery -->
                ${(() => {
                  const attachments = [];
                  if (Array.isArray(o.pdf_urls)) {
                    o.pdf_urls.forEach(u => {
                      if (u && !attachments.some(a => a.url === u)) {
                        attachments.push({ url: u, title: 'Document / Drawing', note: '' });
                      }
                    });
                  }
                  if (Array.isArray(o.updates)) {
                    o.updates.forEach(up => {
                      if (up.photo_url && !attachments.some(a => a.url === up.photo_url)) {
                        attachments.push({
                          url: up.photo_url,
                          title: up.stage_name || 'Attached File',
                          note: up.update_note || '',
                          created_at: up.created_at
                        });
                      }
                    });
                  }

                  if (attachments.length === 0) return '';

                  return `
                    <div style="margin: 8px 0 10px; padding: 8px 12px; background: #f8fafc; border: 1px solid var(--le-color-border-subtle); border-radius: 8px;">
                      <div style="font-size: 0.78rem; font-weight: 700; color: var(--le-color-dark); margin-bottom: 6px; display: flex; align-items: center; gap: 4px;">
                        <span>📎 Order Attachments &amp; Drawings (${attachments.length}):</span>
                      </div>
                      <div style="display: flex; flex-wrap: wrap; gap: 8px;">
                        ${attachments.map(att => {
                          const resolved = resolveMediaUrl(att.url);
                          const isImg = resolved.match(/\\.(jpeg|jpg|png|gif|webp)(\\?.*)?$/i);
                          return `
                            <div style="display: inline-flex; align-items: center; gap: 6px; background: #ffffff; border: 1px solid var(--le-color-border); border-radius: 6px; padding: 4px 8px; font-size: 0.75rem;">
                              ${isImg ? `
                                <a href="${escapeHtml(resolved)}" target="_blank" rel="noopener noreferrer" title="View image">
                                  <img src="${escapeHtml(resolved)}" style="width: 22px; height: 22px; object-fit: cover; border-radius: 4px; border: 1px solid #cbd5e1;" onerror="this.style.display='none'" />
                                </a>
                              ` : `<span>📄</span>`}
                              <a href="${escapeHtml(resolved)}" target="_blank" rel="noopener noreferrer" style="color: var(--le-accent); font-weight: 600; text-decoration: underline; max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
                                ${escapeHtml(att.note ? att.note : (att.title || 'View File'))}
                              </a>
                            </div>
                          `;
                        }).join('')}
                      </div>
                    </div>
                  `;
                })()}

                <!-- Factory Manager Stage Update Workbench Card -->
                ${(state.activeStageUpdateOrder?.id === o.id) ? `
                  <div class="le-make-stage-card">
                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px;">
                      <div style="display: flex; align-items: center; gap: 8px;">
                        <span style="font-size: 1.25rem;">🏭</span>
                        <h4 style="margin: 0; font-size: 1rem; color: #0369a1; font-family: var(--le-font-sans); font-weight: 700;">
                          Factory Production Progress Workbench
                        </h4>
                      </div>
                      <button type="button" style="background:none; border:none; font-size: 16px; cursor:pointer; color: #64748b;" onclick="window.LE_MAKE.closeStageUpdate()">✕ Close</button>
                    </div>

                    ${state.stageUpdateForm.error ? `
                      <div style="background: rgba(220,38,38,0.08); color: #dc2626; border: 1px solid rgba(220,38,38,0.25); border-radius: 6px; padding: 8px 12px; font-size: 0.82rem; margin-bottom: 12px;">
                        ${escapeHtml(state.stageUpdateForm.error)}
                      </div>
                    ` : ''}

                    <!-- Interactive Visual Sequential Stepper -->
                    <div style="display: flex; gap: 6px; overflow-x: auto; padding: 8px 4px 12px 4px; margin-bottom: 12px; border-bottom: 1px dashed rgba(2, 132, 199, 0.2);">
                      ${PRODUCTION_STAGES.map((st, idx) => {
                        const curIdx = PRODUCTION_STAGES.indexOf(o.status);
                        const isCompleted = curIdx >= 0 && idx < curIdx;
                        const isCurrent = idx === curIdx;
                        const isNext = (curIdx === -1 && idx === 0) || (idx === curIdx + 1);
                        let bg = '#f8fafc';
                        let color = '#94a3b8';
                        let border = '1px solid #cbd5e1';
                        let icon = `${idx + 1}`;
                        if (isCompleted) {
                          bg = '#ecfdf5';
                          color = '#059669';
                          border = '1px solid #10b981';
                          icon = '✓';
                        } else if (isCurrent) {
                          bg = '#eff6ff';
                          color = '#0284c7';
                          border = '2px solid #0284c7';
                          icon = '●';
                        } else if (isNext) {
                          bg = '#fff7ed';
                          color = '#ea580c';
                          border = '2px dashed #ea580c';
                          icon = '➔';
                        }
                        return `
                          <div style="flex: 1; min-width: 95px; background: ${bg}; border: ${border}; border-radius: 6px; padding: 6px 8px; font-size: 0.72rem; text-align: center; color: ${color}; display: flex; flex-direction: column; align-items: center; gap: 2px;">
                            <span style="font-weight: 800; font-size: 0.78rem;">${icon} Stage ${idx + 1}</span>
                            <span style="font-weight: 600; line-height: 1.1;">${escapeHtml(st)}</span>
                            <span style="font-size: 0.65rem; text-transform: uppercase; font-weight: 700; margin-top: 2px;">
                              ${isCompleted ? 'Done' : (isCurrent ? 'Active' : (isNext ? 'Next Allowed' : 'Locked'))}
                            </span>
                          </div>
                        `;
                      }).join('')}
                    </div>

                    <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; margin-bottom: 12px;">
                      <div>
                        <label class="le-make-label" style="font-weight: 700; color: #0f172a;">Production Stage * (Sequential Progression)</label>
                        <select class="le-make-select" onchange="window.LE_MAKE.state.stageUpdateForm.stage = this.value; window.LE_MAKE.render();">
                          ${PRODUCTION_STAGES.map((st, idx) => {
                            const curIdx = PRODUCTION_STAGES.indexOf(o.status);
                            const isPast = curIdx >= 0 && idx < curIdx;
                            const isCurrent = idx === curIdx;
                            const isNext = (curIdx === -1 && idx === 0) || (idx === curIdx + 1);
                            const isLocked = !isPast && !isCurrent && !isNext;

                            let label = `${idx + 1}. ${st}`;
                            if (isCurrent) label += ' (Current Stage - add photo/remarks)';
                            else if (isNext) label += ' ➔ (Next Sequential Stage) [Allowed]';
                            else if (isPast) label += ' ✓ (Completed)';
                            else if (isLocked) label += ' 🔒 (Locked: Sequential)';

                            return `<option value="${st}" ${state.stageUpdateForm.stage === st ? 'selected' : ''} ${isLocked ? 'disabled' : ''}>${label}</option>`;
                          }).join('')}
                        </select>
                      </div>

                      <div>
                        <label class="le-make-label" style="font-weight: 700; color: #0f172a;">
                          Stage Progress Photo (Camera or Gallery)
                        </label>
                        <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                          <label class="le-make-btn le-make-btn-secondary le-make-btn-sm" style="cursor: pointer; display: inline-flex; align-items: center; gap: 4px; margin: 0;">
                            📷 Snap Photo
                            <input type="file" style="display: none;" 
                              accept="image/*" 
                              capture="environment" 
                              onchange="window.LE_MAKE.handleStagePhotoSelected(event)" 
                              ${state.stageUpdateForm.uploading ? 'disabled' : ''} />
                          </label>
                          <label class="le-make-btn le-make-btn-secondary le-make-btn-sm" style="cursor: pointer; display: inline-flex; align-items: center; gap: 4px; margin: 0;">
                            📁 Browse Gallery
                            <input type="file" style="display: none;" 
                              accept="image/*" 
                              onchange="window.LE_MAKE.handleStagePhotoSelected(event)" 
                              ${state.stageUpdateForm.uploading ? 'disabled' : ''} />
                          </label>
                          ${state.stageUpdateForm.uploading ? `
                            <span style="font-size: 0.78rem; color: var(--le-accent); font-weight: 600;">⏳ Uploading...</span>
                          ` : ''}
                          ${state.stageUpdateForm.previewUrl ? `
                            <a href="${escapeHtml(state.stageUpdateForm.previewUrl)}" target="_blank" rel="noopener noreferrer">
                              <img src="${escapeHtml(state.stageUpdateForm.previewUrl)}" class="le-make-stage-thumb" style="width: 36px; height: 36px; border-radius: 4px;" alt="Preview" />
                            </a>
                            <span style="font-size: 0.75rem; color: var(--le-success); font-weight: 600;">✓ Ready</span>
                          ` : ''}
                        </div>
                        <div style="font-size: 0.72rem; color: var(--le-color-muted); margin-top: 4px;">
                          Capture directly with mobile camera or choose from device gallery (JPG, PNG, WebP).
                        </div>
                      </div>
                    </div>

                    <div style="margin-bottom: 12px;">
                      <label class="le-make-label" style="font-weight: 700; color: #0f172a;">Progress Notes / Remarks</label>
                      <textarea class="le-make-textarea" rows="2" placeholder="e.g. Frame fabrication completed, moving to powder coat booth..."
                        oninput="window.LE_MAKE.state.stageUpdateForm.note = this.value">${escapeHtml(state.stageUpdateForm.note)}</textarea>
                    </div>

                    <div style="display: flex; justify-content: flex-end; gap: 8px;">
                      <button type="button" class="le-make-btn le-make-btn-secondary le-make-btn-sm" onclick="window.LE_MAKE.closeStageUpdate()">
                        Cancel
                      </button>
                      <button type="button" class="le-make-btn le-make-btn-primary le-make-btn-sm" style="background: #0284c7;"
                        onclick="window.LE_MAKE.handleStageSubmit(${o.id})" ${state.stageUpdateForm.saving || state.stageUpdateForm.uploading ? 'disabled' : ''}>
                        ${state.stageUpdateForm.saving ? '⏳ Saving...' : '📢 Save Stage &amp; Broadcast Alert'}
                      </button>
                    </div>
                  </div>
                ` : ''}

                <!-- Multi-Item breakdown if present -->
                ${(o.items && o.items.length > 0) ? `
                  <div style="background: var(--le-color-bg-alt); border-radius: 8px; padding: 10px 12px; font-size: 0.82rem; border: 1px solid var(--le-color-border-subtle); display: flex; flex-direction: column; gap: 8px;">
                    <div style="font-weight: 700; color: var(--le-color-dark);">
                      Customized Product Items (${o.items.length}):
                    </div>
                    <div style="display: flex; flex-direction: column; gap: 6px;">
                      ${o.items.map(it => {
                        const rawDrawing = it.technical_drawing_url 
                          ? it.technical_drawing_url
                          : (Array.isArray(it.pdf_urls) && it.pdf_urls.length > 0 ? it.pdf_urls[0] : null);
                        const drawingUrl = rawDrawing ? resolveMediaUrl(rawDrawing) : null;
                        return `
                          <div style="display: flex; justify-content: space-between; align-items: center; background: #ffffff; padding: 6px 10px; border-radius: 6px; border: 1px solid var(--le-color-border-subtle); flex-wrap: wrap; gap: 6px;">
                            <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                              <strong style="color: var(--le-color-dark);">${escapeHtml(it.product_name)}</strong>
                              ${it.is_customized ? `<span class="le-make-badge-customized" style="font-size: 0.68rem; padding: 1px 6px;">[Custom Size]</span>` : ''}
                              <span style="color: var(--le-color-muted); font-size: 0.78rem;">(${escapeHtml(it.custom_dimensions || it.dimensions_text || it.size_label || 'Standard')})</span>
                              ${it.color_name ? `<span style="font-size: 0.75rem; color: #475569; background: #f1f5f9; padding: 1px 6px; border-radius: 4px;">🎨 ${escapeHtml(it.color_name)}</span>` : ''}
                              ${it.item_notes ? `<span style="font-size: 0.75rem; color: var(--le-color-muted); font-style: italic;">Remarks: "${escapeHtml(it.item_notes)}"</span>` : ''}
                              <span style="font-weight: 700; background: var(--le-color-bg-alt); padding: 1px 6px; border-radius: 10px; font-size: 0.75rem;">${it.quantity}x</span>
                              ${it.item_sale_price ? `<span style="color: var(--le-success); font-weight: 600; font-size: 0.78rem;">৳${Number(it.item_sale_price).toLocaleString()} / unit</span>` : ''}
                            </div>
                            <div style="display: flex; align-items: center; gap: 8px;">
                              ${drawingUrl ? `
                                <a href="${escapeHtml(drawingUrl)}" target="_blank" rel="noopener noreferrer" style="display: inline-flex; align-items: center; gap: 4px; color: var(--le-accent); font-weight: 700; font-size: 0.75rem; text-decoration: underline; background: rgba(255,106,0,0.08); padding: 3px 8px; border-radius: 4px; border: 1px solid rgba(255,106,0,0.2);">
                                  📐 View Drawing / Photo
                                </a>
                              ` : `<span style="color: var(--le-color-muted); font-size: 0.72rem; font-style: italic;">No drawing</span>`}
                            </div>
                          </div>
                        `;
                      }).join('')}
                    </div>
                  </div>
                ` : ''}
              </div>
            `).join('')}
          </div>
        `}
      </div>
    `;
  }

  function renderHistoryModal() {
    if (!state.historyModalOpen || !state.historyModalProduct) return '';

    const prod = state.historyModalProduct;
    const history = state.historyData;

    return `
      <div class="le-make-modal-backdrop" onclick="if(event.target === this) window.LE_MAKE.closeHistoryModal()">
        <div class="le-make-modal" style="max-width: 750px;">
          <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid var(--le-color-border); padding-bottom: 14px; margin-bottom: 16px;">
            <div>
              <h3 class="le-make-modal-title">
                📊 Purchase &amp; Customization History
              </h3>
              <p style="margin: 3px 0 0; font-size: 0.82rem; color: var(--le-color-muted);">
                ${escapeHtml(prod.product_name)} (<span style="font-family: var(--le-font-mono); color: var(--le-accent); font-weight: 700;">${escapeHtml(prod.product_code || 'CODE')}</span>)
              </p>
            </div>
            <button style="background: none; border: none; font-size: 20px; cursor: pointer; color: var(--le-color-muted);" onclick="window.LE_MAKE.closeHistoryModal()">✕</button>
          </div>

          ${state.historyLoading ? `
            <div class="le-make-loading-screen">
              <div class="le-make-spinner"></div>
              <p>Fetching purchase history from database...</p>
            </div>
          ` : `
            <div>
              <!-- Stats summary cards -->
              <div style="display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 12px; margin-bottom: 18px;">
                <div style="background: var(--le-color-bg-alt); border: 1px solid var(--le-color-border); border-radius: 8px; padding: 14px; text-align: center;">
                  <div style="font-size: 1.35rem; font-weight: 800; color: var(--le-color-dark); font-family: var(--le-font-serif);">${history?.total_ordered || 0}</div>
                  <div style="font-size: 0.72rem; color: var(--le-color-muted); text-transform: uppercase; font-weight: 700; letter-spacing: 0.05em; margin-top: 4px;">Total Units Ordered</div>
                </div>
                <div style="background: #fffaf7; border: 1px solid rgba(255,106,0,0.25); border-radius: 8px; padding: 14px; text-align: center;">
                  <div style="font-size: 1.35rem; font-weight: 800; color: var(--le-accent); font-family: var(--le-font-serif);">${history?.customized_count || 0}</div>
                  <div style="font-size: 0.72rem; color: #c2410c; text-transform: uppercase; font-weight: 700; letter-spacing: 0.05em; margin-top: 4px;">Customized Units</div>
                </div>
                <div style="background: var(--le-success-bg); border: 1px solid rgba(22,163,74,0.2); border-radius: 8px; padding: 14px; text-align: center;">
                  <div style="font-size: 1.35rem; font-weight: 800; color: var(--le-success); font-family: var(--le-font-serif);">${history?.order_count || 0}</div>
                  <div style="font-size: 0.72rem; color: var(--le-success); text-transform: uppercase; font-weight: 700; letter-spacing: 0.05em; margin-top: 4px;">Total Orders</div>
                </div>
              </div>

              <!-- History Table -->
              <h4 style="margin: 0 0 10px; font-size: 0.85rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--le-color-muted);">
                Historical Orders Log
              </h4>
              ${(!history?.history || history.history.length === 0) ? `
                <p style="text-align: center; color: var(--le-color-muted); padding: 2rem 0;">No purchase records found for this product.</p>
              ` : `
                <div class="le-make-table-container" style="max-height: 280px; overflow-y: auto;">
                  <table class="le-make-table">
                    <thead>
                      <tr>
                        <th>Order #</th>
                        <th>Customer</th>
                        <th>Date</th>
                        <th>Dimensions</th>
                        <th>Qty</th>
                        <th>Customized?</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${history.history.map(h => `
                        <tr>
                          <td><code style="font-family: var(--le-font-mono); font-weight: 700; color: var(--le-accent); font-size: 0.85rem;">${escapeHtml(h.order_number)}</code></td>
                          <td>${escapeHtml(h.customer_name)}</td>
                          <td>${h.order_date ? new Date(h.order_date).toLocaleDateString() : '—'}</td>
                          <td style="${h.is_customized ? 'color: var(--le-accent); font-weight: 600;' : ''}">${escapeHtml(h.custom_dimensions || 'Standard')}</td>
                          <td style="font-weight: 700; text-align: center;">${h.quantity}</td>
                          <td>
                            ${h.is_customized ? `<span class="le-make-badge-customized">✨ Custom</span>` : `<span style="color: var(--le-color-light); font-size: 0.75rem;">Standard</span>`}
                          </td>
                        </tr>
                      `).join('')}
                    </tbody>
                  </table>
                </div>
              `}
            </div>
          `}
        </div>
      </div>
    `;
  }

  function renderDiffModal() {
    if (!state.diffModalOpen || !state.activeDiffOrder) return '';

    const order = state.activeDiffOrder;
    const diff = state.diffData;

    return `
      <div class="le-make-modal-backdrop" onclick="if(event.target === this) window.LE_MAKE.closeDiffModal()">
        <div class="le-make-modal">
          <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid var(--le-color-border); padding-bottom: 14px; margin-bottom: 16px;">
            <div>
              <h3 class="le-make-modal-title">
                Version Approval: ${escapeHtml(order.furniture_name)}
              </h3>
              <p style="margin: 3px 0 0; font-size: 0.82rem; color: var(--le-color-muted);">
                Active Version: <strong>v${order.current_version || 1}</strong> | Previously Approved: <strong>v${order.approved_version || 'None'}</strong>
              </p>
            </div>
            <button style="background: none; border: none; font-size: 20px; cursor: pointer; color: var(--le-color-muted);" onclick="window.LE_MAKE.closeDiffModal()">✕</button>
          </div>

          ${state.diffLoading ? `
            <div class="le-make-loading-screen">
              <div class="le-make-spinner"></div>
              <p>Calculating side-by-side technical differences...</p>
            </div>
          ` : `
            <div>
              <div style="background: rgba(255,106,0,0.08); border: 1px solid rgba(255,106,0,0.25); border-radius: var(--le-radius-sm); padding: 12px 16px; margin-bottom: 16px; font-size: 0.85rem; color: #c2410c;">
                <strong>Designer Action Notice:</strong> The furniture designer has reviewed this order and set specifications/pricing. Review before approving.
              </div>

              ${diff?.fieldChanges && diff.fieldChanges.length > 0 ? `
                <div style="margin-bottom: 16px;">
                  <h4 class="le-make-section-title" style="font-size: 0.95rem; margin-bottom: 8px;">Modified Order Fields</h4>
                  <div class="le-make-table-container">
                    <table class="le-make-table">
                      <thead>
                        <tr>
                          <th>Property</th>
                          <th style="color: var(--le-danger);">Previous (v${diff.version_from})</th>
                          <th style="color: var(--le-success);">Updated (v${diff.version_to})</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${diff.fieldChanges.map(ch => `
                          <tr>
                            <td><strong>${escapeHtml(ch.field.replace(/_/g, ' '))}</strong></td>
                            <td style="background: rgba(220,38,38,0.04); color: var(--le-danger);">${escapeHtml(String(ch.old_value || '—'))}</td>
                            <td style="background: rgba(22,163,74,0.04); color: var(--le-success); font-weight: 700;">${escapeHtml(String(ch.new_value || '—'))}</td>
                          </tr>
                        `).join('')}
                      </tbody>
                    </table>
                  </div>
                </div>
              ` : `
                <p style="font-size: 0.85rem; color: var(--le-color-muted); margin-bottom: 16px;">
                  No conflicting field differences found. Technical specifications and pricing have been validated.
                </p>
              `}

              <!-- Multi-Item breakdown with technical blueprints & unit sale prices -->
              ${(order.items && order.items.length > 0) ? `
                <div style="margin-bottom: 16px;">
                  <h4 class="le-make-section-title" style="font-size: 0.95rem; margin-bottom: 8px;">Product Items &amp; Technical Drawings (${order.items.length})</h4>
                  <div style="display: flex; flex-direction: column; gap: 8px;">
                    ${order.items.map(it => {
                      const rawDrawing = it.technical_drawing_url 
                        ? it.technical_drawing_url
                        : (Array.isArray(it.pdf_urls) && it.pdf_urls.length > 0 ? it.pdf_urls[0] : null);
                      const drawingUrl = rawDrawing ? resolveMediaUrl(rawDrawing) : null;
                      return `
                        <div style="display: flex; justify-content: space-between; align-items: center; background: var(--le-color-bg-alt); padding: 8px 12px; border-radius: 6px; border: 1px solid var(--le-color-border-subtle); flex-wrap: wrap; gap: 8px;">
                          <div>
                            <div style="display: flex; align-items: center; gap: 6px;">
                              <strong style="color: var(--le-color-dark);">${escapeHtml(it.product_name)}</strong>
                              ${it.is_customized ? `<span class="le-make-badge-customized" style="font-size: 0.68rem; padding: 1px 6px;">Custom Size</span>` : ''}
                              <span style="font-weight: 700; background: #ffffff; padding: 1px 6px; border-radius: 10px; font-size: 0.75rem;">${it.quantity}x</span>
                            </div>
                            <div style="font-size: 0.78rem; color: var(--le-color-muted); margin-top: 2px;">
                              Dimensions: <span style="color: ${it.is_customized ? 'var(--le-accent)' : 'inherit'}; font-weight: ${it.is_customized ? '700' : '400'};">${escapeHtml(it.custom_dimensions || it.dimensions_text || it.size_label || 'Standard')}</span>
                              ${it.spec_name ? ` &bull; Spec: ${escapeHtml(it.spec_name)}` : ''}
                              ${it.color_name ? ` &bull; Color: ${escapeHtml(it.color_name)}` : ''}
                            </div>
                            ${it.designer_notes ? `<div style="font-size: 0.75rem; color: #6366f1; margin-top: 2px; font-style: italic;">Designer Note: ${escapeHtml(it.designer_notes)}</div>` : ''}
                          </div>
                          <div style="display: flex; align-items: center; gap: 10px;">
                            ${it.item_sale_price ? `<div style="text-align: right;"><div style="font-size: 0.72rem; color: var(--le-color-muted);">Unit Sale</div><strong style="color: var(--le-success); font-size: 0.88rem;">৳${Number(it.item_sale_price).toLocaleString()}</strong></div>` : ''}
                            ${drawingUrl ? `
                              <a href="${escapeHtml(drawingUrl)}" target="_blank" rel="noopener noreferrer" style="display: inline-flex; align-items: center; gap: 4px; color: var(--le-accent); font-weight: 700; font-size: 0.75rem; text-decoration: underline; background: rgba(255,106,0,0.08); padding: 4px 10px; border-radius: 4px; border: 1px solid rgba(255,106,0,0.2);">
                                📐 Blueprint
                              </a>
                            ` : `<span style="color: var(--le-color-muted); font-size: 0.72rem; font-style: italic;">No blueprint</span>`}
                          </div>
                        </div>
                      `;
                    }).join('')}
                  </div>
                </div>
              ` : ''}

              <!-- Pricing Summary -->
              <div class="le-make-subpanel" style="margin-bottom: 20px;">
                <div style="font-size: 0.95rem; font-weight: 700; color: var(--le-color-dark);">
                  Customer Sale Price: <strong style="color: var(--le-success);">${order.sale_price ? `৳${Number(order.sale_price).toLocaleString()}` : 'Awaiting Final Pricing'}</strong>
                </div>
              </div>

              <!-- Approval Action Buttons -->
              <div style="display: flex; gap: 12px; justify-content: flex-end;">
                <button class="le-make-btn le-make-btn-danger" onclick="window.LE_MAKE.handleRejectVersion(${order.id}, ${order.current_version})">
                  ✕ Request Revision
                </button>
                <button class="le-make-btn le-make-btn-success" onclick="window.LE_MAKE.handleApproveVersion(${order.id}, ${order.current_version})">
                  ✔ Approve Version v${order.current_version} &amp; Proceed
                </button>
              </div>
            </div>
          `}
        </div>
      </div>
    `;
  }

  // ─── Payment & Approval Modals ─────────────────────────────────────────────
  function renderPaymentModal() {
    if (!state.paymentModalOrder) return '';
    const o = state.paymentModalOrder;

    return `
      <div class="le-make-modal-backdrop" onclick="if (event.target === this) window.LE_MAKE.closePaymentModal()">
        <div class="le-make-modal-content" style="max-width: 480px; padding: 24px;">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; border-bottom: 1px solid var(--le-color-border); padding-bottom: 12px;">
            <h3 style="margin: 0; font-size: 1.15rem; color: var(--le-color-dark);">
              💳 Record Payment &mdash; ${escapeHtml(o.order_number || `#${o.id}`)}
            </h3>
            <button type="button" style="background: none; border: none; font-size: 20px; cursor: pointer; color: var(--le-color-muted);" onclick="window.LE_MAKE.closePaymentModal()">✕</button>
          </div>

          <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px; margin-bottom: 16px; font-size: 0.85rem;">
            <div style="display: flex; justify-content: space-between; margin-bottom: 4px;">
              <span>Total Order Value:</span>
              <strong>৳${Number(o.sale_price || o.final_price || 0).toLocaleString()}</strong>
            </div>
            <div style="display: flex; justify-content: space-between; margin-bottom: 4px;">
              <span>Total Received:</span>
              <span style="color: #059669; font-weight: 700;">৳${Number(o.money_received || 0).toLocaleString()}</span>
            </div>
            <div style="display: flex; justify-content: space-between; border-top: 1px dashed #cbd5e1; padding-top: 4px;">
              <span>Outstanding Due:</span>
              <strong style="color: #b91c1c;">৳${Number(o.amount_due || 0).toLocaleString()}</strong>
            </div>
          </div>

          ${state.paymentError ? `
            <div style="padding: 10px 12px; background: #fef2f2; border: 1px solid #fecaca; border-radius: 6px; color: #b91c1c; font-size: 0.82rem; margin-bottom: 14px;">
              ${escapeHtml(state.paymentError)}
            </div>
          ` : ''}

          <form onsubmit="window.LE_MAKE.handleRecordPaymentSubmit(event)">
            <div class="le-make-form-group" style="margin-bottom: 12px;">
              <label class="le-make-label">Payment Amount (BDT ৳) *</label>
              <input type="number" min="0.01" step="0.01" class="le-make-input" placeholder="e.g. 5000"
                value="${escapeHtml(state.paymentAmount)}"
                oninput="window.LE_MAKE.state.paymentAmount = this.value" required autofocus />
            </div>

            <div class="le-make-form-group" style="margin-bottom: 12px;">
              <label class="le-make-label">Payment Method</label>
              <select class="le-make-select" onchange="window.LE_MAKE.state.paymentMethod = this.value">
                <option value="CASH" ${state.paymentMethod === 'CASH' ? 'selected' : ''}>Cash</option>
                <option value="BANK_TRANSFER" ${state.paymentMethod === 'BANK_TRANSFER' ? 'selected' : ''}>Bank Transfer / Wire</option>
                <option value="BKASH" ${state.paymentMethod === 'BKASH' ? 'selected' : ''}>bKash</option>
                <option value="NAGAD" ${state.paymentMethod === 'NAGAD' ? 'selected' : ''}>Nagad</option>
                <option value="CHEQUE" ${state.paymentMethod === 'CHEQUE' ? 'selected' : ''}>Cheque</option>
                <option value="CARD" ${state.paymentMethod === 'CARD' ? 'selected' : ''}>Credit / Debit Card</option>
              </select>
            </div>

            <div class="le-make-form-group" style="margin-bottom: 12px;">
              <label class="le-make-label">Reference / Transaction ID (Optional)</label>
              <input type="text" class="le-make-input" placeholder="e.g. TXN-984214, Cheque #0045"
                value="${escapeHtml(state.paymentRef)}"
                oninput="window.LE_MAKE.state.paymentRef = this.value" />
            </div>

            <div class="le-make-form-group" style="margin-bottom: 16px;">
              <label class="le-make-label">Payment Notes (Optional)</label>
              <textarea class="le-make-textarea" rows="2" placeholder="e.g. 50% deposit received by showroom supervisor"
                oninput="window.LE_MAKE.state.paymentNotes = this.value">${escapeHtml(state.paymentNotes)}</textarea>
            </div>

            <div style="display: flex; justify-content: flex-end; gap: 10px;">
              <button type="button" class="le-make-btn le-make-btn-secondary" onclick="window.LE_MAKE.closePaymentModal()">
                Cancel
              </button>
              <button type="submit" class="le-make-btn le-make-btn-primary" ${state.submittingPayment ? 'disabled' : ''}>
                ${state.submittingPayment ? '⏳ Recording...' : 'Record Payment'}
              </button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  function renderApprovalRequestModal() {
    if (!state.approvalRequestModalOrder) return '';
    const o = state.approvalRequestModalOrder;

    return `
      <div class="le-make-modal-backdrop" onclick="if (event.target === this) window.LE_MAKE.closeApprovalRequestModal()">
        <div class="le-make-modal-content" style="max-width: 480px; padding: 24px;">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; border-bottom: 1px solid var(--le-color-border); padding-bottom: 12px;">
            <h3 style="margin: 0; font-size: 1.15rem; color: var(--le-color-dark);">
              ✋ Request Admin Override &mdash; ${escapeHtml(o.order_number || `#${o.id}`)}
            </h3>
            <button type="button" style="background: none; border: none; font-size: 20px; cursor: pointer; color: var(--le-color-muted);" onclick="window.LE_MAKE.closeApprovalRequestModal()">✕</button>
          </div>

          <div style="background: #fffbeb; border: 1px solid #fde68a; border-radius: 8px; padding: 12px; margin-bottom: 16px; font-size: 0.85rem; color: #92400e;">
            This order has an unpaid balance of <strong>৳${Number(o.amount_due || 0).toLocaleString()}</strong>.
            Requesting administrator approval allows production to proceed while payment is pending collection.
          </div>

          ${state.approvalRequestError ? `
            <div style="padding: 10px 12px; background: #fef2f2; border: 1px solid #fecaca; border-radius: 6px; color: #b91c1c; font-size: 0.82rem; margin-bottom: 14px;">
              ${escapeHtml(state.approvalRequestError)}
            </div>
          ` : ''}

          <form onsubmit="window.LE_MAKE.handleSubmitApprovalRequest(event)">
            <div class="le-make-form-group" style="margin-bottom: 16px;">
              <label class="le-make-label">Justification / Notes for Admin *</label>
              <textarea class="le-make-textarea" rows="3" placeholder="e.g. VIP client, cheque will clear on Wednesday, approved by GM"
                oninput="window.LE_MAKE.state.approvalRequestNotes = this.value" required>${escapeHtml(state.approvalRequestNotes)}</textarea>
            </div>

            <div style="display: flex; justify-content: flex-end; gap: 10px;">
              <button type="button" class="le-make-btn le-make-btn-secondary" onclick="window.LE_MAKE.closeApprovalRequestModal()">
                Cancel
              </button>
              <button type="submit" class="le-make-btn le-make-btn-primary" ${state.submittingApprovalRequest ? 'disabled' : ''}>
                ${state.submittingApprovalRequest ? '⏳ Submitting...' : 'Submit Request'}
              </button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  function renderApprovalDecisionModal() {
    if (!state.approvalDecisionModalOrder) return '';
    const o = state.approvalDecisionModalOrder;

    return `
      <div class="le-make-modal-backdrop" onclick="if (event.target === this) window.LE_MAKE.closeApprovalDecisionModal()">
        <div class="le-make-modal-content" style="max-width: 480px; padding: 24px;">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; border-bottom: 1px solid var(--le-color-border); padding-bottom: 12px;">
            <h3 style="margin: 0; font-size: 1.15rem; color: var(--le-color-dark);">
              ⚖️ Production Override Decision &mdash; ${escapeHtml(o.order_number || `#${o.id}`)}
            </h3>
            <button type="button" style="background: none; border: none; font-size: 20px; cursor: pointer; color: var(--le-color-muted);" onclick="window.LE_MAKE.closeApprovalDecisionModal()">✕</button>
          </div>

          <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px; margin-bottom: 16px; font-size: 0.85rem;">
            <div>Customer: <strong>${escapeHtml(o.customer_name || '—')}</strong></div>
            <div>Unpaid Balance Due: <strong style="color: #b91c1c;">৳${Number(o.amount_due || 0).toLocaleString()}</strong></div>
            ${o.admin_approval_request_notes ? `<div style="margin-top: 6px; font-style: italic; color: #475569;">Requester Note: "${escapeHtml(o.admin_approval_request_notes)}"</div>` : ''}
          </div>

          ${state.approvalDecisionError ? `
            <div style="padding: 10px 12px; background: #fef2f2; border: 1px solid #fecaca; border-radius: 6px; color: #b91c1c; font-size: 0.82rem; margin-bottom: 14px;">
              ${escapeHtml(state.approvalDecisionError)}
            </div>
          ` : ''}

          <form onsubmit="window.LE_MAKE.handleSubmitApprovalDecision(event)">
            <div class="le-make-form-group" style="margin-bottom: 12px;">
              <label class="le-make-label">Decision</label>
              <select class="le-make-select" onchange="window.LE_MAKE.state.approvalDecisionType = this.value">
                <option value="approved" ${state.approvalDecisionType === 'approved' ? 'selected' : ''}>✓ Approve Override (Allow Production)</option>
                <option value="rejected" ${state.approvalDecisionType === 'rejected' ? 'selected' : ''}>✕ Reject Override (Enforce Hold)</option>
              </select>
            </div>

            <div class="le-make-form-group" style="margin-bottom: 16px;">
              <label class="le-make-label">Decision Reason / Notes (Optional)</label>
              <textarea class="le-make-textarea" rows="2" placeholder="e.g. Approved per corporate client credit agreement"
                oninput="window.LE_MAKE.state.approvalDecisionNotes = this.value">${escapeHtml(state.approvalDecisionNotes)}</textarea>
            </div>

            <div style="display: flex; justify-content: flex-end; gap: 10px;">
              <button type="button" class="le-make-btn le-make-btn-secondary" onclick="window.LE_MAKE.closeApprovalDecisionModal()">
                Cancel
              </button>
              <button type="submit" class="le-make-btn ${state.approvalDecisionType === 'approved' ? 'le-make-btn-success' : 'le-make-btn-danger'}" ${state.submittingApprovalDecision ? 'disabled' : ''}>
                ${state.submittingApprovalDecision ? '⏳ Saving...' : (state.approvalDecisionType === 'approved' ? 'Confirm Approval' : 'Confirm Rejection')}
              </button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  function renderViewPaymentsModal() {
    if (!state.viewPaymentsModalOrder) return '';
    const o = state.viewPaymentsModalOrder;

    return `
      <div class="le-make-modal-backdrop" onclick="if (event.target === this) window.LE_MAKE.closeViewPaymentsModal()">
        <div class="le-make-modal-content" style="max-width: 600px; padding: 24px;">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; border-bottom: 1px solid var(--le-color-border); padding-bottom: 12px;">
            <h3 style="margin: 0; font-size: 1.15rem; color: var(--le-color-dark);">
              📜 Payment History &mdash; ${escapeHtml(o.order_number || `#${o.id}`)}
            </h3>
            <button type="button" style="background: none; border: none; font-size: 20px; cursor: pointer; color: var(--le-color-muted);" onclick="window.LE_MAKE.closeViewPaymentsModal()">✕</button>
          </div>

          <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px; margin-bottom: 16px; font-size: 0.85rem; display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 8px;">
            <div>Total: <strong>৳${Number(o.sale_price || o.final_price || 0).toLocaleString()}</strong></div>
            <div>Received: <strong style="color: #059669;">৳${Number(o.money_received || 0).toLocaleString()}</strong></div>
            <div>Due: <strong style="color: #b91c1c;">৳${Number(o.amount_due || 0).toLocaleString()}</strong></div>
          </div>

          ${state.loadingPayments ? `
            <div style="text-align: center; padding: 20px; color: var(--le-color-muted);">
              <div class="le-make-spinner" style="margin: 0 auto 8px;"></div>
              Loading payment records...
            </div>
          ` : (state.orderPayments && state.orderPayments.length > 0 ? `
            <div style="max-height: 320px; overflow-y: auto;">
              <table class="le-make-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Method</th>
                    <th>Ref</th>
                    <th style="text-align: right;">Amount (৳)</th>
                    <th>Receiver</th>
                  </tr>
                </thead>
                <tbody>
                  ${state.orderPayments.map(p => `
                    <tr>
                      <td style="font-size: 0.78rem;">${p.created_at ? new Date(p.created_at).toLocaleString() : '—'}</td>
                      <td><span class="le-make-badge" style="background: #e0f2fe; color: #0369a1; font-size: 0.72rem;">${escapeHtml(p.payment_method || 'CASH')}</span></td>
                      <td style="font-size: 0.78rem; font-family: var(--le-font-mono);">${escapeHtml(p.reference_number || '—')}</td>
                      <td style="text-align: right; font-weight: 700; color: #059669;">৳${Number(p.amount || 0).toLocaleString()}</td>
                      <td style="font-size: 0.78rem;">${escapeHtml(p.received_by_name || p.received_by || 'Staff')}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          ` : `
            <div style="text-align: center; padding: 24px; color: var(--le-color-muted); font-size: 0.85rem;">
              No payment ledger transactions recorded yet.
            </div>
          `)}

          <div style="display: flex; justify-content: flex-end; margin-top: 16px;">
            <button type="button" class="le-make-btn le-make-btn-secondary" onclick="window.LE_MAKE.closeViewPaymentsModal()">
              Close
            </button>
          </div>
        </div>
      </div>
    `;
  }

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function resolveMediaUrl(url) {
    if (!url) return '';
    if (typeof url !== 'string') return url;
    let fullUrl = url.trim();
    if (fullUrl.includes('media-proxy')) {
      return fullUrl;
    }
    if (fullUrl.startsWith('data:') || fullUrl.startsWith('blob:')) {
      return fullUrl;
    }
    if (!fullUrl.startsWith('http://') && !fullUrl.startsWith('https://') && !fullUrl.startsWith('/')) {
      fullUrl = 'https://storage.lenas.me/files/' + fullUrl.replace(/^\/+/, '');
    }
    if (fullUrl.includes('storage.lenas.me') || fullUrl.includes('lenas.me/files/') || fullUrl.includes('make-portal-files')) {
      const base = (apiUrl || '/wp-json/le-make/v1/').replace(/\/$/, '');
      const separator = base.includes('?') ? '&' : '?';
      return `${base}/media-proxy${separator}file=${encodeURIComponent(fullUrl)}`;
    }
    return fullUrl;
  }

  // ─── Login Screen View ─────────────────────────────────────────────────────
  function renderLoginView() {
    return `
      <div class="le-make-login-container">
        <div class="le-make-login-card">
          <div class="le-make-login-header">
            <div class="le-make-login-logo"><span>LE</span></div>
            <h2 class="le-make-login-title">Leading Edge Furniture Portal</h2>
          </div>

          ${state.loginForm.error ? `
            <div class="le-make-login-error">
              <span class="le-make-error-icon">⚠️</span>
              <span>${escapeHtml(state.loginForm.error)}</span>
            </div>
          ` : ''}

          <form onsubmit="window.LE_MAKE.handleLoginSubmit(event)" class="le-make-login-form">
            <div class="le-make-form-group">
              <label class="le-make-label">Username or Email Address</label>
              <input type="text" class="le-make-input" placeholder="Username or email address"
                value="${escapeHtml(state.loginForm.username)}"
                oninput="window.LE_MAKE.state.loginForm.username = this.value"
                required autofocus />
            </div>

            <div class="le-make-form-group">
              <label class="le-make-label">Password</label>
              <input type="password" class="le-make-input" placeholder="••••••••"
                value="${escapeHtml(state.loginForm.password)}"
                oninput="window.LE_MAKE.state.loginForm.password = this.value"
                required />
            </div>

            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 1.25rem;">
              <label style="display: flex; align-items: center; gap: 8px; font-size: 0.85rem; color: var(--le-color-muted); cursor: pointer;">
                <input type="checkbox" ${state.loginForm.remember ? 'checked' : ''}
                  onchange="window.LE_MAKE.state.loginForm.remember = this.checked" />
                Remember this device
              </label>
            </div>

            <button type="submit" class="le-make-btn le-make-btn-primary" style="width: 100%; padding: 13px; font-size: 0.95rem; font-weight: 700;" ${state.loginForm.loading ? 'disabled' : ''}>
              ${state.loginForm.loading ? '⏳ Signing in...' : 'Sign In'}
            </button>
          </form>
        </div>
      </div>
    `;
  }

  // ─── Main Render Function ──────────────────────────────────────────────────
  function render() {
    const root = document.getElementById('le-make-sales-portal-app');
    if (!root) return;

    if (!state.isLoggedIn) {
      root.innerHTML = renderLoginView();
      return;
    }

    if (state.loading) {
      root.innerHTML = `
        <div class="le-make-loading-screen">
          <div class="le-make-spinner"></div>
          <p>Loading Portal...</p>
        </div>
      `;
      return;
    }

    let viewHtml = '';
    if (state.currentTab === 'dashboard') {
      viewHtml = renderDashboardView();
    } else if (state.currentTab === 'catalog') {
      viewHtml = renderCatalogView();
    } else if (state.currentTab === 'create_order') {
      viewHtml = renderCreateOrderView();
    } else if (state.currentTab === 'track_orders') {
      viewHtml = renderTrackOrdersView();
    } else if (state.currentTab === 'requestion') {
      viewHtml = renderCostingRequestsView();
    }

    root.innerHTML = `
      ${renderNavbar()}
      ${viewHtml}
      ${renderDiffModal()}
      ${renderHistoryModal()}
      ${renderPaymentModal()}
      ${renderApprovalRequestModal()}
      ${renderApprovalDecisionModal()}
      ${renderViewPaymentsModal()}
    `;
  }

  // ─── Global Exposure & Initialization ──────────────────────────────────────
  window.LE_MAKE = {
    state,
    setTab,
    uploadCostingFiles,
    submitCostingRequest,
    setPricing,
    saveCostingPrice,
    deleteCostingRequest,
    beginCostingOrder,
    addCostingItem: () => { state.costingForm.items.push({ item_name: '', quantity: 1, remarks: '', file_urls: [] }); render(); },
    removeCostingItem: index => { state.costingForm.items.splice(index, 1); render(); },
    searchCosting: value => {
      state.costingSearch = value;
      const search = document.querySelector('#le-make-sales-portal-app input[placeholder="Search requests"]');
      if (window.LE_MAKE.costingSearchTimer) clearTimeout(window.LE_MAKE.costingSearchTimer);
      window.LE_MAKE.costingSearchTimer = setTimeout(async () => {
        await fetchCostingRequests();
        const input = document.querySelector('#le-make-sales-portal-app input[placeholder="Search requests"]');
        if (input) { input.focus(); input.setSelectionRange(value.length, value.length); }
      }, 250);
    },
    setStatusFilter: (s) => { state.statusFilter = s; render(); },
    handleCatalogSearch: (query) => {
      state.catalogSearch = query;
      fetchData();
    },
    openDrawingModal,
    closeDrawingModal,
    handleProductCardClick,
    handleSelectProductAndOrder: (prodId) => {
      handleProductCardClick(prodId);
      setTab('create_order');
    },
    handleSpecChange,
    handleSizeChange: (szId) => {
      state.selectedSize = (state.selectedSpec?.sizes || []).find(s => s.id === szId) || null;
      render();
    },
    handleColorChange: (clId) => {
      state.selectedColor = (state.selectedSpec?.colors || []).find(c => c.id === clId) || null;
      render();
    },
    toggleCustomSize: () => {
      state.isCustomSize = !state.isCustomSize;
      render();
    },
    toggleCustomSpec,
    toggleCustomColor,
    toggleCustomItemMode: () => {
      state.isCustomItemMode = !state.isCustomItemMode;
      render();
    },
    handleItemFileSelected,
    removeItemAttachedFile,
    handleAddToCart,
    handleRemoveCartItem,
    handleUploadAttachment,
    handleRemoveAttachment,
    handleSubmitOrder,
    handleDeliveryDaysChange,
    handleDeliveryDateChange,
    // Payment & Approval Modals
    openPaymentModal,
    closePaymentModal,
    handleRecordPaymentSubmit,
    openApprovalRequestModal,
    closeApprovalRequestModal,
    handleSubmitApprovalRequest,
    openApprovalDecisionModal,
    closeApprovalDecisionModal,
    handleSubmitApprovalDecision,
    openViewPaymentsModal,
    closeViewPaymentsModal,
    // Order Attachments (Admin, Designer, Salesman)
    openOrderAttach,
    closeOrderAttach,
    handleOrderAttachFileSelected,
    handleOrderAttachSubmit,
    // Factory Manager Workbench
    openStageUpdate,
    closeStageUpdate,
    handleStagePhotoSelected,
    handleStageSubmit,
    // Notifications & Permissions
    toggleNotifDrawer,
    markNotificationRead,
    handleNotificationClick: id => {
      const notice = state.notifications.find(item => Number(item.id) === Number(id));
      markNotificationRead(id);
      if (String(notice?.action_path || '').includes('requestion')) { state.notifDrawerOpen = false; setTab('requestion'); }
    },
    markAllNotificationsRead,
    requestNotificationPermission,
    retryNasConnection: async () => {
      if (!state.user?.isSuperadmin) return;
      state.loading = true;
      render();
      try {
        const res = await api('sync-check', 'POST');
        alert(`Service Status:\n• Primary Service: ${res.nas_online ? 'HEALTHY' : 'UNAVAILABLE'}\n• Orders Synced: ${res.synced_orders || 0}\n• Files Synced: ${res.synced_files || 0}`);
      } catch (e) {
        alert('Status check failed: ' + e.message);
      }
      await fetchData();
    },
    openDiffModal,
    closeDiffModal: () => { state.diffModalOpen = false; render(); },
    openHistoryModal,
    closeHistoryModal: () => { state.historyModalOpen = false; render(); },
    handleApproveVersion,
    handleRejectVersion,
    handleLoginSubmit,
    handleLogout,
    render,
    fetchData,
  };

  // Mount
  async function init() {
    // 1. Immediately render to replace loading skeleton
    render();

    // 2. Check if configuration arrived late via delayed script
    const currentCfg = getConfig();
    if (currentCfg.nonce && !state.currentNonce) state.currentNonce = currentCfg.nonce;
    if (currentCfg.apiUrl) apiUrl = currentCfg.apiUrl;
    if (currentCfg.isLoggedIn && currentCfg.user && !state.isLoggedIn) {
      state.isLoggedIn = true;
      state.user = currentCfg.user;
      render();
    }

    // 3. Verify session via WordPress REST API /auth/me
    // This automatically authenticates any user with an active WordPress login session
    // (such as Administrator, Designer, or Salesperson) even if LiteSpeed served a cached guest page!
    try {
      const session = await api('auth/me');
      if (session && session.isLoggedIn && session.user) {
        state.isLoggedIn = true;
        state.user = session.user;
        if (session.nonce) state.currentNonce = session.nonce;
        state.loading = true;
        render();
        await fetchData();
        return;
      } else if (!state.isLoggedIn) {
        state.isLoggedIn = false;
        state.user = null;
        state.loading = false;
        render();
        return;
      }
    } catch (e) {
      console.warn('[LE-MAKE] Session verification notice:', e.message);
    }

    // 4. If already authenticated via initial config, load data
    if (state.isLoggedIn) {
      state.loading = true;
      render();
      await fetchData();
    } else {
      state.loading = false;
      render();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  // Fallback observer if LiteSpeed Cache executes delayed window.LE_MAKE_CONFIG later
  let pollCount = 0;
  const configPoll = setInterval(() => {
    pollCount++;
    if (window.LE_MAKE_CONFIG && !state.isLoggedIn && window.LE_MAKE_CONFIG.isLoggedIn) {
      clearInterval(configPoll);
      state.isLoggedIn = true;
      state.user = window.LE_MAKE_CONFIG.user;
      state.currentNonce = window.LE_MAKE_CONFIG.nonce || state.currentNonce;
      if (window.LE_MAKE_CONFIG.apiUrl) apiUrl = window.LE_MAKE_CONFIG.apiUrl;
      state.loading = true;
      render();
      fetchData();
    }
    if (pollCount > 20) clearInterval(configPoll);
  }, 500);

  setInterval(() => {
    if (state.isLoggedIn) {
      fetchData();
    }
  }, 15000); // 15s real-time notifications & order auto-refresh
})();
