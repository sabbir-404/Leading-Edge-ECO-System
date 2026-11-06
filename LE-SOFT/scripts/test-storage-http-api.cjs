/**
 * scripts/test-storage-http-api.cjs
 * ─────────────────────────────────────────────────────────────────────────────
 * Real HTTP API verification of Supabase Storage RLS policies and endpoints.
 * Makes actual network calls to the Storage API through Kong Gateway.
 * ─────────────────────────────────────────────────────────────────────────────
 */

const crypto = require('crypto');

const JWT_SECRET = 'super-secret-jwt-token-with-at-least-32-characters-long';
const STORAGE_URL = 'http://127.0.0.1:54321/storage/v1';
const BUCKET = 'make-order-files';

function createJwt(payload) {
    const header = { alg: 'HS256', typ: 'JWT' };
    const encodedHeader = Buffer.from(JSON.stringify(header)).toString('base64url');
    const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const signature = crypto.createHmac('sha256', JWT_SECRET)
        .update(`${encodedHeader}.${encodedPayload}`)
        .digest('base64url');
    return `${encodedHeader}.${encodedPayload}.${signature}`;
}

const now = Math.floor(Date.now() / 1000);
const anonToken = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0';
const serviceRoleToken = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU';

const user1Id = '11111111-1111-4111-a111-111111111111';
const user1Token = createJwt({
    sub: user1Id,
    role: 'authenticated',
    email: 'sales1@leadingedge.com',
    exp: now + 3600
});

const user2Id = '22222222-2222-4222-a222-222222222222';
const user2Token = createJwt({
    sub: user2Id,
    role: 'authenticated',
    email: 'outsider@leadingedge.com',
    exp: now + 3600
});

async function runTests() {
    console.log('=== REAL STORAGE HTTP API VERIFICATION ===');
    const results = [];
    let passedCount = 0;

    // Test 1: Anonymous upload must be rejected (400/401/403)
    try {
        const res = await fetch(`${STORAGE_URL}/object/${BUCKET}/anon_forbidden.txt`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${anonToken}`,
                'Content-Type': 'text/plain'
            },
            body: 'Anon should never write'
        });
        const status = res.status;
        const pass = status === 400 || status === 401 || status === 403;
        results.push({ test: '1. Anonymous Upload Blocked', status, expected: '400/401/403', pass });
        if (pass) passedCount++;
    } catch (e) {
        results.push({ test: '1. Anonymous Upload Blocked', error: e.message, pass: false });
    }

    // Test 2: Authenticated User 1 upload succeeds (200)
    const testFileName = `test_${Date.now()}_drawing.txt`;
    const testFileContent = 'PDF_BINARY_CAD_CONTENT_USER1_OWNED';
    try {
        const res = await fetch(`${STORAGE_URL}/object/${BUCKET}/${testFileName}`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${user1Token}`,
                'Content-Type': 'text/plain'
            },
            body: testFileContent
        });
        const status = res.status;
        const pass = status === 200;
        const json = await res.json().catch(() => ({}));
        results.push({ test: '2. Authenticated User 1 Upload', status, expected: 200, pass, key: json.Key });
        if (pass) passedCount++;
    } catch (e) {
        results.push({ test: '2. Authenticated User 1 Upload', error: e.message, pass: false });
    }

    // Test 3: List objects - User 1 can see their object
    try {
        const res = await fetch(`${STORAGE_URL}/object/list/${BUCKET}`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${user1Token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ prefix: '', limit: 100 })
        });
        const status = res.status;
        const list = await res.json().catch(() => []);
        const found = Array.isArray(list) && list.some(o => o.name === testFileName);
        const pass = status === 200 && found;
        results.push({ test: '3. User 1 Object Listing (Owner View)', status, pass, foundInListing: found });
        if (pass) passedCount++;
    } catch (e) {
        results.push({ test: '3. User 1 Object Listing', error: e.message, pass: false });
    }

    // Test 4: Download object - User 1 (owner) can download
    try {
        const res = await fetch(`${STORAGE_URL}/object/authenticated/${BUCKET}/${testFileName}`, {
            method: 'GET',
            headers: {
                'Authorization': `Bearer ${user1Token}`
            }
        });
        const status = res.status;
        const text = await res.text();
        const pass = status === 200 && text === testFileContent;
        results.push({ test: '4. User 1 Download (Owner Authorization)', status, pass, contentMatched: text === testFileContent });
        if (pass) passedCount++;
    } catch (e) {
        results.push({ test: '4. User 1 Download', error: e.message, pass: false });
    }

    // Test 5: Download object - User 2 (outsider) CANNOT download User 1's private object
    try {
        const res = await fetch(`${STORAGE_URL}/object/authenticated/${BUCKET}/${testFileName}`, {
            method: 'GET',
            headers: {
                'Authorization': `Bearer ${user2Token}`
            }
        });
        const status = res.status;
        // Storage API returns 400 or 403 or 404 when RLS denies row visibility
        const pass = status === 400 || status === 403 || status === 404;
        results.push({ test: '5. User 2 Outsider Download Blocked', status, expected: '400/403/404', pass });
        if (pass) passedCount++;
    } catch (e) {
        results.push({ test: '5. User 2 Outsider Download Blocked', error: e.message, pass: false });
    }

    // Test 6: Signed URL generation - User 1 (owner) can create signed download URL
    let signedPath = null;
    try {
        const res = await fetch(`${STORAGE_URL}/object/sign/${BUCKET}/${testFileName}`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${user1Token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ expiresIn: 60 })
        });
        const status = res.status;
        const json = await res.json().catch(() => ({}));
        signedPath = json.signedURL;
        const pass = status === 200 && !!signedPath;
        results.push({ test: '6. User 1 Signed URL Generation', status, pass, signedURL: signedPath });
        if (pass) passedCount++;
    } catch (e) {
        results.push({ test: '6. User 1 Signed URL Generation', error: e.message, pass: false });
    }

    // Test 7: Anonymous access via signed URL succeeds
    if (signedPath) {
        try {
            const signedFullUrl = `${STORAGE_URL}${signedPath}`;
            const res = await fetch(signedFullUrl, { method: 'GET' });
            const status = res.status;
            const text = await res.text();
            const pass = status === 200 && text === testFileContent;
            results.push({ test: '7. Access via Signed URL (Token Delegation)', status, pass });
            if (pass) passedCount++;
        } catch (e) {
            results.push({ test: '7. Access via Signed URL', error: e.message, pass: false });
        }
    }

    // Test 8: User 2 (outsider) CANNOT delete User 1's file
    try {
        const res = await fetch(`${STORAGE_URL}/object/${BUCKET}/${testFileName}`, {
            method: 'DELETE',
            headers: {
                'Authorization': `Bearer ${user2Token}`
            }
        });
        const status = res.status;
        // When RLS blocks delete, PostgREST / Storage returns 400 or empty deleted array
        const json = await res.json().catch(() => ({}));
        const pass = status === 400 || status === 403 || (Array.isArray(json) && json.length === 0) || json.message?.includes('not found');
        results.push({ test: '8. User 2 Outsider Delete Blocked', status, pass, response: json });
        if (pass) passedCount++;
    } catch (e) {
        results.push({ test: '8. User 2 Outsider Delete Blocked', error: e.message, pass: false });
    }

    // Test 9: User 1 (owner) can delete their own file
    try {
        const res = await fetch(`${STORAGE_URL}/object/${BUCKET}/${testFileName}`, {
            method: 'DELETE',
            headers: {
                'Authorization': `Bearer ${user1Token}`
            }
        });
        const status = res.status;
        const json = await res.json().catch(() => ({}));
        const pass = status === 200;
        results.push({ test: '9. User 1 Owner Delete Allowed', status, pass, response: json });
        if (pass) passedCount++;
    } catch (e) {
        results.push({ test: '9. User 1 Owner Delete Allowed', error: e.message, pass: false });
    }

    console.table(results.map(r => ({ test: r.test, status: r.status, pass: r.pass ? 'PASS' : 'FAIL' })));
    console.log(`\nTOTAL: ${passedCount} / ${results.length} tests passed.`);

    if (passedCount === results.length) {
        console.log('ALL STORAGE HTTP API TESTS PASSED SUCCESSFULLY.');
        process.exit(0);
    } else {
        console.error('SOME STORAGE HTTP API TESTS FAILED.');
        process.exit(1);
    }
}

runTests();

