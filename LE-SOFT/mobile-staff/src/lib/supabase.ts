import { createClient } from '@supabase/supabase-js';
import AsyncStorage from '@react-native-async-storage/async-storage';
import 'react-native-url-polyfill/auto';

// From your LE-SOFT config
const supabaseUrl = 'https://ildkkgjrolcjijwfokek.supabase.co';
const supabaseAnonKey = '***REDACTED_SUPABASE_ANON_JWT***';

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
        storage: AsyncStorage,
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: false,
    },
});
