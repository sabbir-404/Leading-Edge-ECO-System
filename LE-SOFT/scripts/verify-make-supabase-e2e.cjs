// Temporary, uniquely marked Supabase MAKE integration test. Reads credentials
// from the ignored local supabase-config.json, never prints them, and deletes
// its own rows and private storage objects in a finally block.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const configPath = path.join(process.env.APPDATA || '', 'supabase-config.json');
if (!fs.existsSync(configPath)) throw new Error('Local Supabase configuration is unavailable.');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const base = String(config.url || '').replace(/\/$/, '');
const serviceKey = String(config.serviceRoleKey || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '');
const anonKey = String(config.anonKey || '');
const expectedRef = 'ildkkgjrolcjijwfokek';
if (!base || !serviceKey || !anonKey) throw new Error('Supabase service credentials are not configured in the ignored local configuration.');
const host = new URL(base).hostname;
if (host !== `${expectedRef}.supabase.co`) throw new Error('The configured Supabase project does not match the production MAKE project.');

const marker = `LE-VERIFY-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-${crypto.randomBytes(4).toString('hex')}`;
const productCode = `${marker}-P`;
const orderNumber = `${marker}-ORDER`;
const files = [];
const created = { requestId: null, itemId: null, productId: null, orderId: null, paymentId: null };
const passed = [];

async function request(url, method = 'GET', body, key = serviceKey, contentType = 'application/octet-stream') {
  const headers = { apikey: key.startsWith('sb_secret_') ? key : anonKey, Accept: 'application/json' };
  // Opaque sb_secret API keys must only be sent as `apikey`; using one as a
  // bearer token makes Supabase attempt JWT parsing and reject the request.
  if (!key.startsWith('sb_secret_')) headers.Authorization = `Bearer ${key}`;
  const options = { method, headers, signal: AbortSignal.timeout(20000) };
  if (body !== undefined) {
    if (Buffer.isBuffer(body) || body instanceof Uint8Array) {
      headers['Content-Type'] = contentType;
      options.body = body;
    } else {
      headers['Content-Type'] = 'application/json';
      headers.Prefer = 'return=representation';
      options.body = JSON.stringify(body);
    }
  }
  const response = await fetch(url, options);
  const raw = await response.text();
  let data = null;
  try { data = raw ? JSON.parse(raw) : null; } catch {}
  if (!response.ok) throw new Error(`${method} ${new URL(url).pathname} failed (${response.status}): ${data?.message || data?.error || response.statusText}`);
  return data;
}

function db(table, method = 'GET', body, query = '') {
  const url = new URL(`/rest/v1/${table}${query ? `?${query}` : ''}`, base);
  return request(url, method, body);
}

async function check(ok, label) {
  if (!ok) throw new Error(`Verification failed: ${label}`);
  passed.push(label);
}

async function upload(bucket, name, contentType, bytes) {
  const key = `${marker.toLowerCase()}/${name}`;
  const url = new URL(`/storage/v1/object/${bucket}/${key.split('/').map(encodeURIComponent).join('/')}`, base);
  await request(url, 'POST', Buffer.from(bytes), serviceKey, contentType);
  files.push({ bucket, key });
  const readUrl = new URL(`/storage/v1/object/${bucket}/${key.split('/').map(encodeURIComponent).join('/')}`, base);
  const readHeaders = { apikey: serviceKey.startsWith('sb_secret_') ? serviceKey : anonKey };
  if (!serviceKey.startsWith('sb_secret_')) readHeaders.Authorization = `Bearer ${serviceKey}`;
  const read = await fetch(readUrl, { headers: readHeaders, signal: AbortSignal.timeout(20000) });
  const downloaded = Buffer.from(await read.arrayBuffer());
  await check(read.ok && downloaded.equals(Buffer.from(bytes)), `${bucket} private upload reads back byte-for-byte`);
  const anonymous = await fetch(readUrl, { headers: { apikey: anonKey }, signal: AbortSignal.timeout(15000) });
  await check(anonymous.status >= 400, `${bucket} object is inaccessible without authenticated staff credentials`);
  return `supabase://${bucket}/${key}`;
}

async function makePdf() {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([612, 792]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText('LE-SOFT Supabase integration verification', { x: 50, y: 720, size: 15, font, color: rgb(0.15, 0.2, 0.3) });
  page.drawText(marker, { x: 50, y: 690, size: 10, font });
  return Buffer.from(await pdf.save());
}

async function cleanup() {
  const errors = [];
  const deleteRows = async (table, query) => {
    try {
      const existing = await db(table, 'GET', undefined, `${query}&select=id`);
      if (existing?.length) await db(table, 'DELETE', undefined, query);
      const remaining = await db(table, 'GET', undefined, `${query}&select=id`);
      if (remaining?.length) errors.push(`${table} temporary rows remain`);
    } catch (error) { errors.push(`${table} cleanup failed: ${error.message}`); }
  };

  if (!created.orderId) {
    try { const rows = await db('make_orders', 'GET', undefined, `order_number=eq.${encodeURIComponent(orderNumber)}&select=id&limit=1`); created.orderId = rows?.[0]?.id || null; }
    catch (error) { errors.push(`make_orders recovery failed: ${error.message}`); }
  }
  if (created.orderId) {
    const related = `order_id=eq.${encodeURIComponent(created.orderId)}`;
    await deleteRows('make_order_updates', related);
    await deleteRows('make_order_items', related);
    await deleteRows('make_order_payments', related);
    await deleteRows('make_orders', `id=eq.${encodeURIComponent(created.orderId)}`);
  }
  if (!created.requestId) {
    try { const rows = await db('make_costing_requests', 'GET', undefined, `request_number=eq.${encodeURIComponent(marker)}&select=id&limit=1`); created.requestId = rows?.[0]?.id || null; }
    catch (error) { errors.push(`requestion recovery failed: ${error.message}`); }
  }
  if (!created.itemId && created.requestId) {
    try { const rows = await db('make_costing_request_items', 'GET', undefined, `request_id=eq.${encodeURIComponent(created.requestId)}&item_name=eq.${encodeURIComponent('Integration verification furniture item')}&select=id&limit=1`); created.itemId = rows?.[0]?.id || null; }
    catch (error) { errors.push(`requestion item recovery failed: ${error.message}`); }
  }
  if (!created.productId) {
    try { const rows = await db('make_products', 'GET', undefined, `product_code=eq.${encodeURIComponent(productCode)}&select=id&limit=1`); created.productId = rows?.[0]?.id || null; }
    catch (error) { errors.push(`product recovery failed: ${error.message}`); }
  }
  if (created.itemId && created.productId) {
    try { await db('make_costing_request_items', 'PATCH', { product_id: null }, `id=eq.${encodeURIComponent(created.itemId)}`); } catch (error) { errors.push(`requestion product unlink failed: ${error.message}`); }
    try { await db('make_products', 'PATCH', { requestion_item_id: null }, `id=eq.${encodeURIComponent(created.productId)}`); } catch (error) { errors.push(`product requestion unlink failed: ${error.message}`); }
  }
  if (created.productId) await deleteRows('make_products', `id=eq.${encodeURIComponent(created.productId)}`);
  if (created.itemId) await deleteRows('make_costing_request_items', `id=eq.${encodeURIComponent(created.itemId)}`);
  if (created.requestId) await deleteRows('make_costing_requests', `id=eq.${encodeURIComponent(created.requestId)}`);
  for (const file of files) {
    try {
      const url = new URL('/storage/v1/object/' + file.bucket + '/' + file.key.split('/').map(encodeURIComponent).join('/'), base);
      await request(url, 'DELETE', undefined, serviceKey);
    } catch (error) { errors.push(`${file.bucket} storage cleanup failed: ${error.message}`); }
  }
  for (const bucket of new Set(files.map(file => file.bucket))) {
    try {
      const listUrl = new URL(`/storage/v1/object/list/${bucket}`, base);
      const remaining = await request(listUrl, 'POST', { prefix: `${marker.toLowerCase()}/`, limit: 100, offset: 0 }, serviceKey);
      if (Array.isArray(remaining) && remaining.length) errors.push(`${bucket} test uploads remain after cleanup`);
    } catch (error) { errors.push(`${bucket} storage cleanup verification failed: ${error.message}`); }
  }
  if (errors.length) throw new Error(`Cleanup incomplete: ${errors.join('; ')}`);
}

async function main() {
  const image = fs.readFileSync(path.join(__dirname, '..', 'public', 'logo-black.png'));
  const pdf = await makePdf();
  const imageUrl = await upload('make-order-files', 'reference-image.png', 'image/png', image);
  const pdfUrl = await upload('make-portal-files', 'production-blueprint.pdf', 'application/pdf', pdf);

  const requests = await db('make_costing_requests', 'POST', { request_number: marker, requester_name: 'LE-SOFT automated integration verification', customer_name: 'TEST ONLY — automatic cleanup', remarks: 'Temporary Supabase integration verification.', file_urls: [pdfUrl], status: 'submitted' });
  created.requestId = requests?.[0]?.id;
  await check(!!created.requestId, 'create requestion with PDF reference in Supabase');
  const items = await db('make_costing_request_items', 'POST', { request_id: created.requestId, item_name: 'Integration verification furniture item', quantity: 2, remarks: 'Temporary item; automatic cleanup.', file_urls: [imageUrl], status: 'submitted' });
  created.itemId = items?.[0]?.id;
  await check(!!created.itemId, 'create requestion item with image reference in Supabase');

  const priced = await db('make_costing_request_items', 'PATCH', { product_name: 'Integration Verification Sample Table', product_code: productCode, cost_price: 800, sale_price: 1200, product_image: imageUrl, blueprint_url: pdfUrl, product_drawing_url: pdfUrl, designer_notes: 'Temporary pricing verification.', status: 'priced' }, `id=eq.${created.itemId}`);
  await check(priced?.length === 1 && Number(priced[0].sale_price) === 1200, 'save costing and product drawing fields in Supabase');
  const products = await db('make_products', 'POST', { product_code: productCode, product_name: 'Integration Verification Sample Table', description: `Created from ${marker}`, main_image: imageUrl, blueprint_url: pdfUrl, product_drawing_url: pdfUrl, cost_price: 800, sale_price: 1200, is_active: true, requestion_item_id: created.itemId, created_by: 'LE-SOFT automated integration verification' });
  created.productId = products?.[0]?.id;
  await check(!!created.productId, 'create linked MAKE catalog product in Supabase');
  await db('make_costing_request_items', 'PATCH', { product_id: created.productId }, `id=eq.${created.itemId}`);

  const orders = await db('make_orders', 'POST', { order_number: orderNumber, furniture_name: 'Integration Verification Sample Table', description: `Temporary order for ${marker}`, quantity: 2, designer_name: 'LE-SOFT integration verification', status: 'Placed', priority: 'Normal', customer_name: 'TEST ONLY — automatic cleanup', customer_phone: '0000000000', current_stage: 'Placed', current_version: 1, approval_status: 'pending', cost_price: 800, sale_price: 1200, total_price: 2400, final_price: 2400, money_received: 0, amount_due: 2400, payment_status: 'unpaid', production_hold: true, hold_reason: 'Temporary integration verification.', created_by: 'LE-SOFT automated integration verification' });
  created.orderId = orders?.[0]?.id;
  await check(!!created.orderId, 'create placed order and payment hold in Supabase');
  const orderItems = await db('make_order_items', 'POST', { order_id: created.orderId, product_id: created.productId, product_name: 'Integration Verification Sample Table', quantity: 2, item_cost_price: 800, item_sale_price: 1200, requestion_item_id: created.itemId, technical_drawing_url: pdfUrl, pdf_urls: [pdfUrl], designer_notes: 'Temporary integration verification.' });
  await check(!!orderItems?.[0]?.id, 'create linked order item with drawing in Supabase');
  const payment = await db('make_order_payments', 'POST', { order_id: created.orderId, amount: 2400, payment_method: 'CASH', reference: `${marker}-PAYMENT`, notes: 'Temporary payment verification.', received_by: 'LE-SOFT automated integration verification' });
  created.paymentId = payment?.[0]?.id;
  await check(!!created.paymentId, 'record order payment in Supabase');
  await db('make_orders', 'PATCH', { money_received: 2400, amount_due: 0, payment_status: 'paid', production_hold: false, hold_reason: null }, `id=eq.${created.orderId}`);
  const paid = await db('make_orders', 'GET', undefined, `id=eq.${created.orderId}&select=id,amount_due,payment_status,production_hold`);
  await check(Number(paid?.[0]?.amount_due) === 0 && paid?.[0]?.payment_status === 'paid' && paid?.[0]?.production_hold === false, 'clear order due and production hold');
  const updates = await db('make_order_updates', 'POST', { order_id: created.orderId, status: 'Work in process', stage: 'Work in process', note: 'Temporary production-stage verification.', updated_by: 'LE-SOFT automated integration verification', actor_name: 'LE-SOFT integration verification', actor_role: 'factory_manager', photo_url: imageUrl, photo_urls: [imageUrl] });
  await check(!!updates?.[0]?.id, 'record production stage, remark, and photo in Supabase');
  await db('make_orders', 'PATCH', { current_stage: 'Work in process', current_stage_photo: imageUrl }, `id=eq.${created.orderId}`);
  const read = await db('make_orders', 'GET', undefined, `id=eq.${created.orderId}&select=id,current_stage,current_stage_photo,amount_due`);
  await check(read?.[0]?.current_stage === 'Work in process' && Number(read?.[0]?.amount_due) === 0, 'read paid order and production stage in Supabase');
  await db('make_orders', 'PATCH', { quantity: 3, special_instructions: 'Temporary alteration verification.' }, `id=eq.${created.orderId}`);
  await db('make_order_items', 'PATCH', { quantity: 3 }, `order_id=eq.${created.orderId}`);
  await db('make_products', 'PATCH', { sale_price: 1250 }, `id=eq.${created.productId}`);
  const altered = await db('make_orders', 'GET', undefined, `id=eq.${created.orderId}&select=id,quantity,special_instructions`);
  const alteredItem = await db('make_order_items', 'GET', undefined, `order_id=eq.${created.orderId}&select=id,quantity`);
  const alteredProduct = await db('make_products', 'GET', undefined, `id=eq.${created.productId}&select=id,sale_price`);
  await check(Number(altered?.[0]?.quantity) === 3 && Number(alteredItem?.[0]?.quantity) === 3 && Number(alteredProduct?.[0]?.sale_price) === 1250, 'alter order quantity and catalog price in Supabase');
}

main()
  .catch(error => { console.error(error.message); process.exitCode = 1; })
  .finally(async () => {
    try { await cleanup(); } catch (error) { console.error(error.message); process.exitCode = 1; }
    if (!process.exitCode) console.log(`PASS: ${passed.length} Supabase MAKE checks; requestion, catalog, order, payment, production stage, alteration, private storage, and cleanup completed.`);
  });
