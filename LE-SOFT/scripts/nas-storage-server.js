/**
 * Authenticated, encrypted-at-rest file service for LE-SOFT's TrueNAS host.
 *
 * Required environment:
 *   NAS_JWT_SECRET              PostgREST HS256 signing secret (never the JWT itself)
 *   NAS_STORAGE_ENCRYPTION_KEY  32-byte base64 key dedicated to media encryption
 *   PORT                        Optional, defaults to 8080
 *
 * Existing file URLs remain compatible. Reads, uploads, and deletes require a
 * short-lived bearer JWT with role nas_authenticated (or an admin role). Legacy
 * plaintext objects are encrypted and atomically replaced on their first read.
 */
'use strict';

const express = require('express');
const multer = require('multer');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const fsp = require('fs/promises');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');

const app = express();
const PORT = Number(process.env.PORT || 8080);
const UPLOADS_DIR = path.resolve(process.env.NAS_STORAGE_PATH || path.join(__dirname, 'uploads'));
const INCOMING_DIR = path.join(UPLOADS_DIR, '.incoming');
const MAX_FILE_BYTES = Math.max(1, Number(process.env.NAS_STORAGE_MAX_FILE_MB || 100)) * 1024 * 1024;
const MAGIC = Buffer.from('LEF1');

const INLINE_SAFE_MIME = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
};

const ATTACHMENT_MIME = {
  '.psd': 'image/vnd.adobe.photoshop',
  '.svg': 'image/svg+xml',
  '.dxf': 'application/dxf',
  '.dwg': 'application/acad',
  '.step': 'application/step',
  '.stp': 'application/step',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

const ALLOWED_UPLOAD_EXTENSIONS = new Set([
  ...Object.keys(INLINE_SAFE_MIME),
  ...Object.keys(ATTACHMENT_MIME),
]);

function validateUploadedFileContent(filePath, ext) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    if (stat.size <= 0) return { ok: false, status: 400, error: 'Empty upload is rejected' };
    const maxSvgBytes = 5 * 1024 * 1024;
    if (ext === '.svg' && stat.size > maxSvgBytes) {
      return { ok: false, status: 413, error: 'SVG exceeds maximum permitted payload size' };
    }
    const readLen = ext === '.svg' ? stat.size : Math.min(stat.size, 65536);
    const buf = Buffer.alloc(readLen);
    let offset = 0;
    while (offset < readLen) {
      const n = fs.readSync(fd, buf, offset, readLen - offset, offset);
      if (n <= 0) break;
      offset += n;
    }
    const view = buf.subarray(0, offset);

    if (ext === '.jpg' || ext === '.jpeg') {
      if (view.length < 3 || view[0] !== 0xff || view[1] !== 0xd8 || view[2] !== 0xff) {
        return { ok: false, status: 415, error: 'File magic bytes do not match JPEG' };
      }
    } else if (ext === '.png') {
      const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      if (view.length < 8 || !view.subarray(0, 8).equals(pngSig)) {
        return { ok: false, status: 415, error: 'File magic bytes do not match PNG' };
      }
    } else if (ext === '.gif') {
      const hdr = view.subarray(0, 6).toString('ascii');
      if (hdr !== 'GIF87a' && hdr !== 'GIF89a') {
        return { ok: false, status: 415, error: 'File magic bytes do not match GIF' };
      }
    } else if (ext === '.webp') {
      if (view.length < 12 || view.subarray(0, 4).toString('ascii') !== 'RIFF' || view.subarray(8, 12).toString('ascii') !== 'WEBP') {
        return { ok: false, status: 415, error: 'File magic bytes do not match WEBP' };
      }
    } else if (ext === '.bmp') {
      if (view.length < 2 || view.subarray(0, 2).toString('ascii') !== 'BM') {
        return { ok: false, status: 415, error: 'File magic bytes do not match BMP' };
      }
    } else if (ext === '.pdf') {
      if (view.length < 5 || view.subarray(0, 5).toString('ascii') !== '%PDF-') {
        return { ok: false, status: 415, error: 'File magic bytes do not match PDF' };
      }
    } else if (ext === '.dwg') {
      if (view.length < 4 || view.subarray(0, 4).toString('ascii') !== 'AC10') {
        return { ok: false, status: 415, error: 'File magic bytes do not match DWG' };
      }
    } else if (ext === '.psd') {
      // Adobe Photoshop header: signature '8BPS' + version 1 (PSD) or 2 (PSB), min 26-byte header.
      if (
        view.length < 26 ||
        view.subarray(0, 4).toString('ascii') !== '8BPS' ||
        view[4] !== 0x00 ||
        (view[5] !== 0x01 && view[5] !== 0x02)
      ) {
        return { ok: false, status: 415, error: 'File magic bytes do not match PSD' };
      }
    } else if (ext === '.svg') {
      const text = view.toString('utf8');
      if (!/<svg[\s>]/i.test(text)) {
        return { ok: false, status: 415, error: 'Invalid SVG payload' };
      }
      if (/<script\b|\bon[a-z]+\s*=|javascript:|<foreignObject\b|(?:xlink:)?href\s*=\s*['"]\s*(?:javascript:|data:text\/html)/i.test(text)) {
        return { ok: false, status: 400, error: 'SVG active script content is rejected' };
      }
    }
    return { ok: true };
  } finally {
    fs.closeSync(fd);
  }
}

function getKey() {
  const value = String(process.env.NAS_STORAGE_ENCRYPTION_KEY || '').trim();
  if (!value) throw new Error('NAS_STORAGE_ENCRYPTION_KEY is required');
  let key;
  try { key = Buffer.from(value, 'base64'); } catch {}
  if (!key || key.length !== 32) {
    try { key = Buffer.from(value, 'hex'); } catch {}
  }
  if (!key || key.length !== 32) throw new Error('NAS_STORAGE_ENCRYPTION_KEY must encode exactly 32 bytes (base64 or hex)');
  return key;
}

const jwtSecret = process.env.NAS_JWT_SECRET_B64
  ? Buffer.from(process.env.NAS_JWT_SECRET_B64, 'base64').toString('utf8')
  : String(process.env.NAS_JWT_SECRET || '');
if (jwtSecret.length < 32) throw new Error('NAS_JWT_SECRET must be configured with the PostgREST JWT signing secret');
const encryptionKey = getKey();
fs.mkdirSync(INCOMING_DIR, { recursive: true, mode: 0o700 });

function safeRelativePath(value) {
  const raw = String(value || '');
  if (/[\x00-\x1f<>:"|?*]/.test(raw) || /^[a-zA-Z]:/.test(raw)) return null;
  const normalized = raw.replace(/\\/g, '/').replace(/^\/+/, '');
  const segments = normalized.split('/');
  if (!normalized || segments.some(part => !part || part === '.' || part === '..' || part.startsWith('.'))) return null;
  return segments.join(path.sep);
}

function verifyJwt(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return false;
  let header, claims, signature;
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    signature = Buffer.from(parts[2], 'base64url');
  } catch { return false; }
  if (header.alg !== 'HS256' || !['nas_authenticated', 'admin', 'service_role'].includes(String(claims.role || ''))) return false;
  const now = Math.floor(Date.now() / 1000);
  if (typeof claims.exp !== 'number' || claims.exp <= now) return false;
  if (typeof claims.nbf === 'number' && claims.nbf > now) return false;
  const expected = crypto.createHmac('sha256', jwtSecret).update(`${parts[0]}.${parts[1]}`).digest();
  return signature.length === expected.length && crypto.timingSafeEqual(signature, expected);
}

function requireAuth(req, res, next) {
  const match = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ''));
  if (!match || !verifyJwt(match[1])) return res.status(401).json({ success: false, error: 'Unauthorized' });
  next();
}

function encryptBuffer(input) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey, iv);
  const ciphertext = Buffer.concat([cipher.update(input), cipher.final()]);
  return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), ciphertext]);
}

function decryptBuffer(input) {
  if (input.length < 32 || !input.subarray(0, 4).equals(MAGIC)) throw new Error('Encrypted file header is invalid');
  const iv = input.subarray(4, 16);
  const tag = input.subarray(16, 32);
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(input.subarray(32)), decipher.final()]);
}

async function encryptFile(sourcePath, destinationPath) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey, iv);
  const temporaryPath = `${destinationPath}.${crypto.randomUUID()}.tmp`;
  const output = fs.createWriteStream(temporaryPath, { mode: 0o600 });
  output.write(Buffer.alloc(32)); // authenticated header patched after the GCM tag is known
  await pipeline(fs.createReadStream(sourcePath), cipher, output);
  const fd = await fsp.open(temporaryPath, 'r+');
  try { await fd.write(Buffer.concat([MAGIC, iv, cipher.getAuthTag()]), 0, 32, 0); await fd.sync(); }
  finally { await fd.close(); }
  await fsp.rename(temporaryPath, destinationPath);
}

async function readProtectedFile(relativePath) {
  const absolutePath = path.resolve(UPLOADS_DIR, relativePath);
  if (!absolutePath.startsWith(`${UPLOADS_DIR}${path.sep}`)) return null;
  const encryptedPath = `${absolutePath}.enc`;
  try {
    const stat = await fsp.stat(encryptedPath);
    if (!stat.isFile()) return null;
    const encrypted = await fsp.readFile(encryptedPath);
    return { data: decryptBuffer(encrypted), path: encryptedPath };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  // Migrate older files in place. The plaintext filename is removed only after
  // the encrypted file has been completely written and synced.
  try {
    const stat = await fsp.stat(absolutePath);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null;
    await encryptFile(absolutePath, encryptedPath);
    const encrypted = await fsp.readFile(encryptedPath);
    const data = decryptBuffer(encrypted);
    await fsp.unlink(absolutePath);
    return { data, path: encryptedPath };
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function encryptExistingFiles() {
  let migrated = 0;
  let alreadyEncrypted = 0;
  let errors = 0;
  async function visit(directory) {
    for (const entry of await fsp.readdir(directory, { withFileTypes: true })) {
      if (entry.name === '.incoming' || entry.name.endsWith('.tmp')) continue;
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) { await visit(absolute); continue; }
      if (!entry.isFile() || entry.name.endsWith('.enc')) continue;
      const target = `${absolute}.enc`;
      try {
        try {
          const encrypted = await fsp.readFile(target);
          decryptBuffer(encrypted); // only remove plaintext when the ciphertext is valid
          await fsp.unlink(absolute);
          alreadyEncrypted++;
          continue;
        } catch (error) { if (error.code !== 'ENOENT') throw error; }
        await encryptFile(absolute, target);
        const originalHash = crypto.createHash('sha256').update(await fsp.readFile(absolute)).digest('hex');
        const encryptedData = await fsp.readFile(target);
        const plaintext = decryptBuffer(encryptedData);
        const migratedHash = crypto.createHash('sha256').update(plaintext).digest('hex');
        if (migratedHash !== originalHash) throw new Error('Integrity check failed');
        await fsp.unlink(absolute);
        migrated++;
      } catch { errors++; }
    }
  }
  await visit(UPLOADS_DIR);
  console.log(`[Storage Server] Legacy-media migration complete: migrated=${migrated} already_encrypted=${alreadyEncrypted} errors=${errors}`);
  if (errors) process.exitCode = 1;
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, INCOMING_DIR),
    filename: (_req, _file, cb) => cb(null, crypto.randomUUID())
  }),
  limits: { fileSize: MAX_FILE_BYTES, files: 1 }
});

app.disable('x-powered-by');
app.use(cors({ origin: true, methods: ['GET', 'HEAD', 'POST', 'OPTIONS'], allowedHeaders: ['Authorization', 'Content-Type', 'X-Subfolder'] }));
app.use(express.json({ limit: '32kb' }));
app.get('/health', (_req, res) => res.json({ status: 'healthy', protectedStorage: true, encryption: 'AES-256-GCM' }));

app.post('/upload', requireAuth, upload.single('file'), async (req, res, next) => {
  const incoming = req.file?.path;
  try {
    if (!req.file) return res.status(400).json({ success: false, error: 'No file uploaded' });
    const subfolder = safeRelativePath(req.headers['x-subfolder'] || '');
    const filename = path.basename(req.file.originalname || '').replace(/[\x00-\x1f<>:"|?*]/g, '_').slice(0, 180);
    if (!filename || !subfolder) return res.status(400).json({ success: false, error: 'Invalid storage path' });
    const ext = path.extname(filename).toLowerCase();
    if (!ALLOWED_UPLOAD_EXTENSIONS.has(ext)) {
      return res.status(415).json({ success: false, error: `Disallowed file extension: ${ext || '(none)'}` });
    }
    const contentCheck = validateUploadedFileContent(incoming, ext);
    if (!contentCheck.ok) {
      return res.status(contentCheck.status).json({ success: false, error: contentCheck.error });
    }
    const relative = path.join(subfolder, filename);
    const targetPath = path.resolve(UPLOADS_DIR, relative);
    if (!targetPath.startsWith(`${UPLOADS_DIR}${path.sep}`)) return res.status(400).json({ success: false, error: 'Invalid storage path' });
    await fsp.mkdir(path.dirname(targetPath), { recursive: true, mode: 0o700 });
    await encryptFile(incoming, `${targetPath}.enc`);
    const sha256 = await new Promise((resolve, reject) => {
      const hash = crypto.createHash('sha256');
      const stream = fs.createReadStream(incoming);
      stream.on('error', reject); stream.on('data', chunk => hash.update(chunk)); stream.on('end', () => resolve(hash.digest('hex')));
    });
    const urlPath = relative.split(path.sep).join('/');
    const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || `${req.hostname}:${PORT}`).split(',')[0].trim();
    const rawProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim().toLowerCase();
    const forwardedHost = /^[a-zA-Z0-9._:-]+$/.test(rawHost) ? rawHost : `${req.hostname}:${PORT}`;
    const forwardedProtocol = rawProto === 'https' ? 'https' : 'http';
    const publicOrigin = `${forwardedProtocol}://${forwardedHost}`;
    res.json({ success: true, filename, urlPath, url: `${publicOrigin}/files/${encodeURI(urlPath)}`, sha256 });
  } catch (error) { next(error); }
  finally { if (incoming) await fsp.unlink(incoming).catch(() => {}); }
});

app.post('/delete', requireAuth, async (req, res, next) => {
  try {
    const relative = safeRelativePath(req.body?.filePath);
    if (!relative) return res.status(400).json({ success: false, error: 'Invalid storage path' });
    const target = path.resolve(UPLOADS_DIR, `${relative}.enc`);
    if (!target.startsWith(`${UPLOADS_DIR}${path.sep}`)) return res.status(400).json({ success: false, error: 'Access denied' });
    try { await fsp.unlink(target); return res.json({ success: true }); }
    catch (error) { if (error.code === 'ENOENT') return res.status(404).json({ success: false, error: 'File not found' }); throw error; }
  } catch (error) { next(error); }
});

app.get(/^\/(?:files\/)?(.+)$/, requireAuth, async (req, res, next) => {
  try {
    let decoded;
    try {
      decoded = decodeURIComponent(req.params[0] || '');
    } catch {
      return res.status(400).json({ success: false, error: 'Malformed path encoding' });
    }
    const relative = safeRelativePath(decoded);
    if (!relative) return res.status(404).end();
    const stored = await readProtectedFile(relative);
    if (!stored) return res.status(404).end();
    const ext = path.extname(relative).toLowerCase();
    const isInlineSafe = Object.prototype.hasOwnProperty.call(INLINE_SAFE_MIME, ext);
    const contentType = INLINE_SAFE_MIME[ext] || ATTACHMENT_MIME[ext] || 'application/octet-stream';
    const disposition = isInlineSafe ? 'inline' : 'attachment';
    res.set({
      'Content-Type': contentType,
      'Content-Length': String(stored.data.length),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'none'; script-src 'none'; sandbox",
      'Content-Disposition': `${disposition}; filename*=UTF-8''${encodeURIComponent(path.basename(relative))}`
    });
    if (req.method === 'HEAD') return res.status(200).end();
    res.status(200).end(stored.data);
  } catch (error) { next(error); }
});

app.use((error, _req, res, _next) => {
  const status = error?.code === 'LIMIT_FILE_SIZE' ? 413 : 500;
  res.status(status).json({ success: false, error: status === 413 ? 'File exceeds the configured upload limit' : 'Storage operation failed' });
});

if (require.main === module) {
  if (process.argv.includes('--encrypt-existing')) {
    encryptExistingFiles().catch(() => { console.error('[Storage Server] Legacy-media migration failed.'); process.exitCode = 1; });
  } else {
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`[Storage Server] Authenticated encrypted storage listening on port ${PORT}`);
      console.log(`[Storage Server] Protected files root: ${UPLOADS_DIR}`);
    });
  }
}

module.exports = {
  app,
  ALLOWED_UPLOAD_EXTENSIONS,
  decryptBuffer,
  encryptBuffer,
  encryptExistingFiles,
  encryptFile,
  readProtectedFile,
  safeRelativePath,
  validateUploadedFileContent,
  verifyJwt,
};
