const { Client } = require('pg');

async function main() {
    for (const [name, port, db] of [['TrueNAS', 54333, 'lesoft'], ['Supabase', 54322, 'postgres']]) {
        const client = new Client({ connectionString: `postgresql://postgres:postgres@127.0.0.1:${port}/${db}` });
        await client.connect();
        const res = await client.query(`
            SELECT grantee, table_name, privilege_type 
            FROM information_schema.role_table_grants 
            WHERE table_schema = 'public' 
              AND table_name LIKE 'make_%' 
              AND privilege_type = 'TRUNCATE'
            ORDER BY grantee, table_name;
        `);
        console.log(`${name} TRUNCATE grants count:`, res.rows.length);
        const grantees = [...new Set(res.rows.map(r => r.grantee))];
        console.log(`${name} Grantees with TRUNCATE:`, grantees);
        if (res.rows.length > 0) {
            console.log(res.rows.slice(0, 10));
        }
        await client.end();
    }
}

main().catch(console.error);

