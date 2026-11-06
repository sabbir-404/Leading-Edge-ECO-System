const { Client } = require('pg');

async function main() {
    const supabase = new Client({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
    await supabase.connect();

    const policies = await supabase.query(`
        SELECT policyname, permissive, roles, cmd, qual, with_check 
        FROM pg_policies 
        WHERE tablename = 'make_orders'
    `);
    console.log('Supabase make_orders policies:', policies.rows);

    await supabase.end();
}

main().catch(console.error);
