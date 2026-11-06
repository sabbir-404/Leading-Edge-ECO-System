# LE-SOFT Ecosystem — Complete MAKE Business Process Audit

**Document Path:** `ECOSYSTEM_AUDIT/MAKE_WORKFLOW_AUDIT.md`  
**Date:** November 4, 2026  
**Module:** MAKE (Manufacturing, Architectural Costing, Kitchen & Furniture Engineering)  
**Systems Covered:** LE-SOFT Desktop Application, `le-make-sales-portal` WordPress Plugin, TrueNAS PostgREST, Supabase Cloud.

---

## 1. End-to-End Business Process Map

The MAKE manufacturing lifecycle consists of 17 interrelated workflows spanning quotation, engineering design, order commitment, factory production, and accounting settlement:

```
[Sales Staff]                        [Design Office]                       [Factory Floor]
      │                                     │                                     │
 1. Costing Requestion ────────────────────>│                                     │
      │                               2. Price Review                             │
      │                                     │                                     │
 3. Product Catalog <───────────────────────┤                                     │
      │                                     │                                     │
 4. Place Order ───────────────────────────>│                                     │
      │                               5. Version Snapshot                         │
      │                                     │                                     │
 6. Customer Approval <─────────────────────┤                                     │
      │                                     │                                     │
 7. Payment / Due Recalculation             │                                     │
      │                                     │                                     │
 8. Production Order Release ────────────────────────────────────────────────────>│
                                                                            9. Stage Timeline
                                                                           10. Factory Photos
                                                                           11. QC & Handover
```

---

## 2. Step-by-Step Workflow Tracing Matrix

### Workflow 1: Product Catalog Creation & Modification
- **Frontend Entry:** Desktop `src/pages/Make/MakeProductCatalog.tsx` & `ProductCreateModal.tsx`; Portal `portal.js` (`renderCatalogView()`).
- **Backend Handler:** Desktop `electron/ipc/handlers/make.ts` (`make:create-product`, `make:update-product`); Portal `class-api-controller.php` (`/products` POST/PUT).
- **Database Tables:** `make_products`, `make_product_images`.
- **Authorization:** Requires `write_products` capability; salesmen cannot alter catalog prices.
- **Failover & Recovery:** Uses `DatabaseFailoverEngine.executeWrite()`. If TrueNAS is offline, writes are journaled to `fallback_write_journal.json`.
- **Desktop vs Portal Parity:** ✅ Full parity. Both support thumbnail uploads, dimensional specifications, and category tagging.

### Workflow 2: Categories, Sizes, Specs, Colors & Dynamic Attributes
- **Frontend Entry:** Desktop `src/pages/Make/MakeProductCatalog.tsx` (Attribute tabs); Portal `portal.js` (Specification modals).
- **Backend Handler:** `CatalogAttributeResolver.ts`, `make:get-attributes`, `make:save-attribute`.
- **Database Tables:** `make_product_categories`, `make_product_specifications`, `make_product_sizes`, `make_product_colors`, and their respective `_links` tables.
- **Natural Key Resolution:** `CatalogAttributeResolver.ts` maps names to existing IDs before insertion to prevent duplicate attribute rows during cloud replay.
- **Desktop vs Portal Parity:** ✅ Full parity.

### Workflow 3: Costing Requestion Creation
- **Frontend Entry:** Desktop `src/pages/Make/MakeCostingRequests.tsx`; Portal `portal.js` (`renderRequestionView()`).
- **Backend Handler:** Desktop `make:create-costing-request`; Portal `class-api-controller.php` (`POST /costing-requests`).
- **Database Tables:** `make_costing_requests`, `make_costing_request_items`.
- **Natural Key:** Automatically generated format `CR-YYYYMMDD-XXXX`.
- **Authorization:** `create_make_costing_request`. Salespeople can create and view only their own requests.
- **Defect Discovered:** On TrueNAS, unauthenticated callers can read all costing requests due to missing `web_anon` table revocation.

### Workflow 4: Multiple Requested Items & Attachments
- **Frontend Entry:** Dynamic line-item repeater with file dropzone for architectural drawings and inspiration photos.
- **Backend Handler:** `DurableUploadService.ts` (`uploadCostingAttachment`).
- **Storage Path:** TrueNAS MinIO `/uploads/costing/` or Supabase Storage `make-order-files/costing/`.
- **Verification:** Byte count and SHA-256 hash verified before persisting database record.
- **Desktop vs Portal Parity:** ✅ Full parity.

### Workflow 5: Requestion Review & Designer Pricing
- **Frontend Entry:** Desktop `MakeCostingRequests.tsx` (Pricing Drawer); Portal `portal.js` (Designer Costing Modal).
- **Backend Handler:** `make:price-costing-request`, `POST /costing-requests/{id}/price`.
- **Database Columns Updated:** `make_costing_request_items.estimated_cost`, `estimated_sale_price`, `designer_notes`, `status = 'priced'`.
- **Price Shielding:** Salespeople viewing the priced request see only `estimated_sale_price`; `estimated_cost` is stripped by server-side serializers.
- **Desktop vs Portal Parity:** ✅ Full parity.

### Workflow 6: Product Creation from Approved Costing Request
- **Frontend Entry:** "Promote to Catalog Product" action button in priced request view.
- **Backend Handler:** `make:convert-request-to-product`.
- **Database Action:** Inserts into `make_products`, links attributes, and sets `converted_product_id` on the source costing item.
- **Desktop vs Portal Parity:** Desktop has automated single-click promotion; portal requires manual catalog entry from specs.

### Workflow 7: Customer & Salesperson Association
- **Frontend Entry:** Desktop `PlaceOrder.tsx` (Customer Search Dropdown); Portal `portal.js` (`renderOrderForm()`).
- **Backend Handler:** `crm_customers` / `billing_customers` lookup.
- **Salesperson ID:** Defaults to the logged-in staff ID (`salesman_id = actor.id`).
- **Authorization:** Salespeople cannot reassign orders to other staff members; only administrators can change `salesman_id`.
- **Desktop vs Portal Parity:** ✅ Full parity.

### Workflow 8: Manufacturing Order Placement
- **Frontend Entry:** Desktop `src/pages/Make/PlaceOrder.tsx`; Portal `portal.js` (`handlePlaceOrder()`).
- **Backend Handler:** `MakeOrderService.createOrder()`, `POST /orders`.
- **Database Tables:** `make_orders`, `make_order_items`, `make_order_parts`, `make_order_versions`.
- **Order Number Format:** `LE-ORD-YYYYMMDD-XXXX` (natural business key).
- **Initial Status:** `Pending Approval` (approval_status: `awaiting_designer`).
- **Version Number:** Initialized to `1`.
- **Desktop vs Portal Parity:** ✅ Full parity.

### Workflow 9: Order Modification & Version History
- **Frontend Entry:** Desktop `TrackOrders.tsx` (Edit Order); Portal `portal.js` (Modify Order Modal).
- **Backend Handler:** `MakeOrderService.modifyOrder()`, `POST /orders/{id}/modify`.
- **Database Tables:** Inserts snapshot into `make_order_versions`, logs changes to `make_order_alteration_log`.
- **Version Increment:** Increments `current_version` (e.g. `v1 -> v2`). If order was previously approved, resets status to `modification_pending_approval`.
- **Desktop vs Portal Parity:** ✅ Full parity.

### Workflow 10: Multi-Stage Customer & Administrative Approval
- **Workflow Rules:**
  1. **Designer Approval:** Sets `cost_price`, `sale_price`, and approves drawings.
  2. **Salesperson Confirmation:** Confirms customer accepted pricing and delivery timeline.
  3. **Admin Due-Balance Override:** If `amount_due > 0`, order cannot enter factory production without explicit admin approval (`admin_approval_status = 'approved'`).
- **Backend Handler:** `MakeOrderService.approveOrder()`, `POST /orders/{id}/approve`.
- **Desktop vs Portal Parity:** ✅ Full parity.

### Workflow 11: Payment & Due Balance Management
- **Frontend Entry:** "Record Payment" modal in Track Orders and Sales Portal.
- **Backend Handler:** `MakeOrderService.recordPayment()`, `POST /orders/{id}/payments`.
- **Database Action:**
  - Inserts row in `make_order_payments`.
  - Atomically recalculates:
    $$\text{money\_received} = \sum \text{payments}$$
    $$\text{amount\_due} = \text{final\_price} - \text{money\_received}$$
  - Updates `payment_status`: `unpaid` ($=0$), `partial` ($>0$ and $<\text{final}$), `paid` ($=\text{final}$).
- **Desktop vs Portal Parity:** ✅ Full parity.

### Workflow 12: Production Stage Updates
- **Frontend Entry:** Factory Manager Kanban Board / Timeline Drawer (`TrackOrders.tsx`).
- **Backend Handler:** `MakeProductionService.updateStage()`.
- **Allowed Stages:** `Pending`, `Wood Work`, `Sanding`, `Polish / Finishing`, `Upholstery`, `Fitting`, `Quality Control`, `Packaging`, `Delivered`.
- **Database Action:** Inserts row into `make_order_updates`, updates `make_orders.current_stage`.
- **Authorization:** Only users with `update_make_production_stage` or `administrator` role can advance stages.

### Workflow 13: Production Photographs & Attachments
- **Frontend Entry:** Stage transition photo upload dropzone.
- **Backend Handler:** `MakeProductionService.uploadStagePhoto()`.
- **Storage:** Persisted to MinIO / Supabase Storage.
- **Schema Compatibility:** Sets `current_stage_photo` on `make_orders` (Migration 058/076). If column is missing in an older schema, gracefully falls back to storing photo in `make_order_updates.photo_url` without failing the stage transition.

### Workflow 14: PDF & Image Generation & Download
- **Desktop Engine:** Client-side PDF generation via `pdf-lib` / HTML5 Canvas in `exportReport.ts`.
- **Portal Engine:** Server/client hybrid in `portal.js` with PDF watermarking (`pdf-watermark.js`).
- **Security Guard:** Downloads validate host origin against approved white-list to prevent server-side request forgery (SSRF).

### Workflow 15: Notifications & Alerts
- **Backend Handler:** `notifications` table on TrueNAS / Supabase.
- **Triggers:** New costing request, order priced, payment received, order released to factory.
- **Desktop UI:** System tray notifications and bell badge in `DashboardLayout.tsx`.
- **Portal UI:** Notification drawer in `portal-notifications.js`.

### Workflow 16: Desktop-to-Portal Synchronization
- **Replication Path:** TrueNAS PostgreSQL acts as authoritative shared master.
- **Latency:** Direct writes on either system are immediately visible to the other when both connect to TrueNAS.
- **Offline Sync:** If portal writes while TrueNAS is offline, records are buffered in Supabase Cloud and transferred to TrueNAS when connectivity resumes via `sync_pending_files_to_nas()`.

### Workflow 17: Outage Recovery & Failover Reconciliation
- **Desktop Engine:** `DatabaseFailoverEngine.ts` and `DurableOutboxService.ts`.
- **Reconciliation Algorithm:**
  1. Detects TrueNAS recovery via lightweight query probe.
  2. Reads pending entries from `fallback_write_journal.json`.
  3. Replays inserts/updates using natural business keys (`order_number`).
  4. Marks entries `reconciled` and removes from journal.
  5. Flushes pending media from `DurableUploadService`.

---

## 3. Workflow Defect & Gap Analysis

1. **Cloud Mutation Rejection:** During Supabase fallback, Workflow 8 (Place Order) and Workflow 11 (Record Payment) fail because `make-data-gateway` is missing on Supabase Cloud.
2. **TrueNAS Anonymously Readable Costing Requests:** Workflow 3 leaks custom customer specifications to unauthenticated network clients.
3. **Storage Bucket Cross-Read:** In Workflow 13 and 14, private CAD drawings can be read by unauthorized users via direct Supabase Storage API calls due to missing row-level object policies.

