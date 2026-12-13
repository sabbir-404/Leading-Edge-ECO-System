import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Security boundary regression tests for wordpress-plugin/le-make-sales-portal.
 * Verifies authentication, permission boundaries, salesperson isolation,
 * auditor read-only restrictions, media XSS protection, and notification scoping.
 */

const wpPluginRoot = path.resolve(__dirname, '../../../wordpress-plugin/le-make-sales-portal');
const apiControllerPath = path.join(wpPluginRoot, 'includes', 'class-api-controller.php');
const nasClientPath = path.join(wpPluginRoot, 'includes', 'class-nas-db-client.php');
const mainPluginPath = path.join(wpPluginRoot, 'le-make-sales-portal.php');

describe('WordPress MAKE Sales Portal — Security & Permission Boundaries', () => {
    const apiSrc = fs.readFileSync(apiControllerPath, 'utf8');
    const nasClientSrc = fs.readFileSync(nasClientPath, 'utf8');
    const mainSrc = fs.readFileSync(mainPluginPath, 'utf8');

    it('check_publish_permission does NOT accept public anon_key as a valid publish secret', () => {
        const start = apiSrc.indexOf('function check_publish_permission');
        const end = apiSrc.indexOf('function auth_login', start);
        expect(start).toBeGreaterThan(-1);
        expect(end).toBeGreaterThan(start);
        const fnBody = apiSrc.slice(start, end);
        expect(fnBody).not.toMatch(/get_anon_key\(\)/);
        expect(fnBody).not.toMatch(/hash_equals\(\$anon_key/);
    });

    it('enforces salesperson order ownership via assert_can_access_order on all order-ID endpoints', () => {
        const guardedMethods = [
            'approve_order_version',
            'reject_order_version',
            'get_version_diff',
            'get_order_versions',
            'attach_file_to_order',
            'request_production_approval',
            'record_order_payment',
            'get_order_payments',
        ];

        for (const method of guardedMethods) {
            const start = apiSrc.indexOf(`public function ${method}(`);
            expect(start, `Missing method ${method}`).toBeGreaterThan(-1);
            const nextMethod = apiSrc.indexOf('public function ', start + 20);
            const body = nextMethod > start ? apiSrc.slice(start, nextMethod) : apiSrc.slice(start);
            expect(body, `${method} must enforce assert_can_access_order`).toContain('assert_can_access_order(');
        }
    });

    it('registers read-only make_auditor role and blocks auditor write operations', () => {
        expect(mainSrc).toContain("add_role('make_auditor'");
        expect(apiSrc).toContain('function is_auditor_user');
        expect(apiSrc).toContain("'isAuditor'");
        expect(apiSrc).toContain('Auditor accounts have read-only access');
    });

    it('scopes get_stats and notifications by linked le_nas_user_id rather than raw WP user ID', () => {
        const statsStart = apiSrc.indexOf('public function get_stats(');
        const statsEnd = apiSrc.indexOf('public function get_system_status(', statsStart);
        const statsBody = apiSrc.slice(statsStart, statsEnd);
        expect(statsBody).toContain("get_user_meta($current_user->ID, 'le_nas_user_id', true)");

        const markReadStart = nasClientSrc.indexOf('public function mark_notification_read(');
        const markReadEnd = nasClientSrc.indexOf('public function mark_all_notifications_read(', markReadStart);
        const markReadBody = nasClientSrc.slice(markReadStart, markReadEnd);
        expect(markReadBody).toContain('recipient_id');
    });

    it('does not serve SVG inline via media_proxy MIME map (prevents stored XSS)', () => {
        const proxyStart = apiSrc.indexOf('public function media_proxy(');
        const proxyEnd = apiSrc.indexOf('public function request_production_approval(', proxyStart);
        const proxyBody = apiSrc.slice(proxyStart, proxyEnd);
        expect(proxyBody).not.toContain('image/svg+xml');
        expect(proxyBody).toContain("header('X-Content-Type-Options: nosniff')");
        expect(proxyBody).toContain("header('Cache-Control: private, no-store, max-age=0')");
    });

    it('create_order initializes requested_delivery_date cleanly without undefined $req_date', () => {
        const createStart = apiSrc.indexOf('public function create_order(');
        const createEnd = apiSrc.indexOf('public function approve_order_version(', createStart);
        const createBody = apiSrc.slice(createStart, createEnd);
        expect(createBody).toContain('$req_date =');
    });
});
