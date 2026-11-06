const { Client } = require('pg');

async function main() {
    for (const [name, port, db] of [['TrueNAS', 54333, 'lesoft'], ['Supabase', 54322, 'postgres']]) {
        const client = new Client({ connectionString: `postgresql://postgres:postgres@127.0.0.1:${port}/${db}` });
        await client.connect();
        
        console.log(`\n=================== ${name} ROLE INHERITANCE ===================`);
        const rolesToCheck = ['nas_authenticated', 'authenticated', 'anon', 'web_anon'];
        const existingRolesRes = await client.query(`SELECT rolname FROM pg_roles WHERE rolname = ANY($1)`, [rolesToCheck]);
        const existingRoles = existingRolesRes.rows.map(r => r.rolname);
        
        for (const r of existingRoles) {
            const check = await client.query(`SELECT pg_has_role($1, 'nas_replicator', 'MEMBER') as has_rep`, [r]);
            console.log(`Does ${r} have membership in nas_replicator?`, check.rows[0].has_rep);
        }

        // Check if nas_replicator is granted to PUBLIC or other roles
        const directGrants = await client.query(`
            SELECT r.rolname as role, m.rolname as member
            FROM pg_auth_members am
            JOIN pg_roles r ON r.oid = am.roleid
            JOIN pg_roles m ON m.oid = am.member
            WHERE r.rolname = 'nas_replicator';
        `);
        console.log('Direct members of nas_replicator:', directGrants.rows);

        await client.end();
    }
}

main().catch(console.error);
