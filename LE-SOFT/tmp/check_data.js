import { createClient } from '@supabase/supabase-js';

const url = 'https://ildkkgjrolcjijwfokek.supabase.co';
const anonKey = '***REDACTED_SUPABASE_ANON_JWT***';

const supabase = createClient(url, anonKey);

async function check() {
    console.log('Checking billing_customers...');
    const { data, error, count } = await supabase.from('billing_customers').select('*', { count: 'exact' });
    if (error) { console.error(error); return; }
    console.log(`Total customers: ${count}`);
    console.log('Sample:', data.slice(0, 2));

    console.log('\nChecking bill_items...');
    const { count: itemCount } = await supabase.from('bill_items').select('*', { count: 'exact', head: true });
    console.log(`Total bill items: ${itemCount}`);
}

check();
