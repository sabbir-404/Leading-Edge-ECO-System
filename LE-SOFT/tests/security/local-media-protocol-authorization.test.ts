import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { net } from 'electron';
import { MediaProtocolService } from '../../electron/services/media/MediaProtocolService';
import { resolveImageSrc } from '../../src/utils/imageSrc';

vi.mock('../../electron/supabase', () => ({
    getCfAccessHeaders: () => ({}),
    getNasStorageAuthHeaders: () => ({}),
    getNasStorageCandidates: () => ['http://127.0.0.1:8081'],
    getNasStorageUrl: () => 'http://127.0.0.1:8081'
}));

describe('Local Media Protocol Security & Authorization Grants (Phase 2.A)', () => {
    let service: MediaProtocolService;
    let tempRoot: string;
    let approvedDir: string;
    let unapprovedDir: string;
    let validApprovedFile: string;
    let unapprovedImageFile: string;
    let secretFile: string;

    beforeEach(() => {
        tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'media-security-test-'));
        approvedDir = path.join(tempRoot, 'approved-cache');
        unapprovedDir = path.join(tempRoot, 'unapproved-secrets');

        fs.mkdirSync(approvedDir, { recursive: true });
        fs.mkdirSync(unapprovedDir, { recursive: true });

        validApprovedFile = path.join(approvedDir, 'sample-photo.png');
        unapprovedImageFile = path.join(unapprovedDir, 'private-blueprint.png');
        secretFile = path.join(unapprovedDir, 'passwords.txt');

        fs.writeFileSync(validApprovedFile, Buffer.from('approved-image-bytes'));
        fs.writeFileSync(unapprovedImageFile, Buffer.from('confidential-drawing-bytes'));
        fs.writeFileSync(secretFile, 'admin:supersecret123');

        MediaProtocolService.resetInstance();
        service = MediaProtocolService.getInstance();
        service.addApprovedRoot(approvedDir);

        vi.spyOn(net, 'fetch').mockImplementation(async (fileUrl: any) => {
            return new Response(Buffer.from('binary-content'), {
                status: 200,
                headers: { 'content-type': 'image/png' }
            }) as any;
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
        if (tempRoot && fs.existsSync(tempRoot)) {
            try {
                fs.rmSync(tempRoot, { recursive: true, force: true });
            } catch {}
        }
    });

    it('1. An approved image can load (both via approved root and explicit grant)', async () => {
        // A. Image inside configured approved root
        const rootResponse = await (service as any).handleLocalFile('/' + validApprovedFile);
        expect(rootResponse.status).toBe(200);
        expect(rootResponse.headers.get('Content-Type')).toBe('image/png');

        // B. Image outside approved root granted explicitly
        const grant = service.grantLocalMediaAccess(unapprovedImageFile, 1);
        expect(grant.token).toMatch(/^g_[0-9a-f]{48}$/);
        expect(grant.url).toBe(`app-media://grant/${grant.token}?w=1`);

        const grantedResponse = await (service as any).handleGrantedFile(grant.token, 1);
        expect(grantedResponse.status).toBe(200);
        expect(grantedResponse.headers.get('Content-Type')).toBe('image/png');
    });

    it('2. An unapproved local file cannot load', async () => {
        // A. Direct ungranted access to private image outside approved root is rejected
        const imageResponse = await (service as any).handleLocalFile('/' + unapprovedImageFile);
        expect(imageResponse.status).toBe(403);
        const text = await imageResponse.text();
        expect(text).toContain('Forbidden: Local filesystem path is not authorized');

        // B. Direct ungranted access to non-media secret file is rejected
        const secretResponse = await (service as any).handleLocalFile('/' + secretFile);
        expect(secretResponse.status).toBe(403);

        // C. Directory access is rejected
        expect(() => service.grantLocalMediaAccess(approvedDir, 1)).toThrow(/directory/i);
    });

    it('3. Path traversal is rejected', async () => {
        const traversalPaths = [
            approvedDir + '/../unapproved-secrets/private-blueprint.png',
            '/C:/LE-SOFT/../../Windows/System32/drivers/etc/hosts',
            '..%2f..%2fpasswords.txt',
            approvedDir + '/sub/\0/traversal.png'
        ];

        for (const p of traversalPaths) {
            const response = await (service as any).handleLocalFile(p);
            expect([400, 403, 404]).toContain(response.status);
            if (response.status === 400) {
                const body = await response.text();
                expect(body).toContain('Invalid path traversal');
            }
        }
    });

    it('4. A symlink outside an allowed root is rejected', async () => {
        const symlinkPath = path.join(approvedDir, 'escaped-symlink.png');
        try {
            fs.symlinkSync(unapprovedImageFile, symlinkPath, 'file');
        } catch (e: any) {
            // Windows unprivileged developer mode may omit SeCreateSymbolicLinkPrivilege in some runners
            if (e.code === 'EPERM') return;
            throw e;
        }

        // Even though symlink resides inside approvedDir, realpath points to unapprovedDir
        const response = await (service as any).handleLocalFile('/' + symlinkPath);
        expect(response.status).toBe(403);
        const text = await response.text();
        expect(text).toContain('Forbidden: Local filesystem path is not authorized');
    });

    it('5. A token from one renderer window cannot be used by another', async () => {
        // Grant issued specifically to windowId = 1
        const grant = service.grantLocalMediaAccess(unapprovedImageFile, 1);

        // Window 1 (legitimate requester) can load it
        const win1Response = await (service as any).handleGrantedFile(grant.token, 1);
        expect(win1Response.status).toBe(200);

        // Window 2 (different window) attempts to use Window 1's token
        const win2Response = await (service as any).handleGrantedFile(grant.token, 2);
        expect(win2Response.status).toBe(403);
        const text = await win2Response.text();
        expect(text).toContain('Forbidden: Cross-window media access prohibited');

        // Stripping ?w= (null callerWindowId) must fail closed on window-bound grants
        const missingWinResponse = await (service as any).handleGrantedFile(grant.token, null);
        expect(missingWinResponse.status).toBe(403);

        // Authoritative Electron webContentsId always overrides forged ?w= query parameter
        const forgedRequest = {
            url: `app-media://grant/${grant.token}?w=1`,
            webContentsId: 2,
        } as unknown as Request;
        expect(service.resolveRequestCallerWindowId(forgedRequest)).toBe(2);
    });

    it('6. Expired or revoked grants are rejected', async () => {
        // A. Revoked grant
        const grantA = service.grantLocalMediaAccess(unapprovedImageFile, 1);
        expect(service.revokeGrant(grantA.token)).toBe(true);

        const revokedResponse = await (service as any).handleGrantedFile(grantA.token, 1);
        expect(revokedResponse.status).toBe(403);
        expect(await revokedResponse.text()).toContain('Forbidden: Unapproved media grant');

        // B. Expired grant (using negative TTL)
        const grantB = service.grantLocalMediaAccess(unapprovedImageFile, 1, -5000);
        const expiredResponse = await (service as any).handleGrantedFile(grantB.token, 1);
        expect(expiredResponse.status).toBe(403);
        expect(await expiredResponse.text()).toContain('Forbidden: Expired media grant');
    });

    it('7. Existing NAS, Supabase and public media images continue working', async () => {
        // A. NAS media routing
        const nasUrl = 'https://storage.lenas.me/files/product-images/executive-chair.png';
        expect(resolveImageSrc(nasUrl)).toBe('app-media://nas/files/product-images/executive-chair.png');

        const nasResponse = await (service as any).handleRemoteMedia(new URL('app-media://nas/files/product-images/executive-chair.png'));
        expect(nasResponse.status).toBe(200);

        // B. Public Supabase media routing
        const supabaseUrl = 'https://ildkkgjrolcjijwfokek.supabase.co/storage/v1/object/public/products/chair.jpg';
        expect(resolveImageSrc(supabaseUrl)).toBe(supabaseUrl);

        // C. Remote public HTTP media
        const remoteUrl = 'https://example.com/catalog/furniture.jpg';
        const remoteReq = new URL('app-media://remote?url=' + encodeURIComponent(remoteUrl));
        const remoteResponse = await (service as any).handleRemoteMedia(remoteReq);
        expect(remoteResponse.status).toBe(200);

        // D. Opaque grant URLs are preserved by resolveImageSrc
        const grantUrl = 'app-media://grant/g_abcdef0123456789?w=1';
        expect(resolveImageSrc(grantUrl)).toBe(grantUrl);
    });
});

