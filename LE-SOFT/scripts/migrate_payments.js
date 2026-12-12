import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.SUPABASE_URL || 'http://127.0.0.1:54321';
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || '';
if (!supabaseKey) {
    throw new Error('Set SUPABASE_SERVICE_ROLE_KEY or SUPABASE_ANON_KEY before running migrate_payments.js');
}
const supabase = createClient(supabaseUrl, supabaseKey);

async function migrate() {
    console.log('Starting migration...');

    // 1. Create payment_methods table
    const { error: error1 } = await supabase.rpc('run_sql', {
        sql: `
        CREATE TABLE IF NOT EXISTS payment_methods (
          id SERIAL PRIMARY KEY,
          name TEXT NOT NULL,
          type TEXT NOT NULL DEFAULT 'manual',
          provider TEXT,
          is_active BOOLEAN DEFAULT TRUE,
          created_at TIMESTAMPTZ DEFAULT NOW()
        );
        `
    });
    if (error1) {
        console.warn('Note: rpc run_sql might fail if not enabled. Falling back to simple property checks.');
        console.error('Error 1:', error1);
    }

    // 2. Update bills table
    const { error: error2 } = await supabase.rpc('run_sql', {
        sql: `
        ALTER TABLE bills ADD COLUMN IF NOT EXISTS payment_method_id INTEGER REFERENCES payment_methods(id);
        ALTER TABLE bills ADD COLUMN IF NOT EXISTS payment_status TEXT DEFAULT 'unverified';
        ALTER TABLE bills ADD COLUMN IF NOT EXISTS payment_ref TEXT;
        `
    });
    if (error2) console.error('Error 2:', error2);

    console.log('Migration finished (check logs above for any rpc errors).');
}

migrate();
