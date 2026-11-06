const { Client } = require('pg');

async function main() {
    for (const [name, port, db] of [['TrueNAS', 54333, 'lesoft'], ['Supabase', 54322, 'postgres']]) {
        const client = new Client({ connectionString: `postgresql://postgres:postgres@127.0.0.1:${port}/${db}` });
        await client.connect();
        
        // 1. Get all make_% tables
        const tablesRes = await client.query(`
            SELECT table_name 
            FROM information_schema.tables 
            WHERE table_schema = 'public' AND table_name LIKE 'make_%'
            ORDER BY table_name;
        `);
        const tables = tablesRes.rows.map(r => r.table_name);
        
        // 2. Get triggers on each table
        const triggersRes = await client.query(`
            SELECT event_object_table as table_name, trigger_name, action_timing, event_manipulation, action_orientation
            FROM information_schema.triggers
            WHERE trigger_schema = 'public' AND event_object_table LIKE 'make_%'
            ORDER BY event_object_table, trigger_name;
        `);
        
        console.log(`\n=== ${name} (${tables.length} tables found) ===`);
        for (const tbl of tables) {
            const trigs = triggersRes.rows.filter(t => t.table_name === tbl).map(t => `${t.trigger_name} (${t.action_timing} ${t.event_manipulation} ${t.action_orientation})`);
            console.log(`- ${tbl}: ${trigs.length > 0 ? trigs.join(', ') : 'NO TRIGGERS'}`);
        }
        
        await client.end();
    }
}

main().catch(console.error);

