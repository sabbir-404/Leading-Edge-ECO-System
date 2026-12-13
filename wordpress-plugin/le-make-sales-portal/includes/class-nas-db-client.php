<?php
/**
 * Cloudflare-Secured PostgREST Database Client with Supabase Failover & Text-Only Cloud Backup
 * 
 * Exclusively communicates via the public Cloudflare SSL Tunnel (https://db.lenas.me)
 * and Supabase Cloud. Bypasses all local network and Tailscale connections.
 * 
 * Architecture:
 * - Primary: TrueNAS PostgreSQL container via Cloudflare Tunnel (https://db.lenas.me)
 * - Backup: Supabase Cloud (https://ildkkgjrolcjijwfokek.supabase.co) storing TEXT ONLY
 * - Offline Resilience: When NAS is offline, reads & writes fallback smoothly to Supabase.
 *   As soon as NAS returns online, offline orders & buffered files are transferred to NAS
 *   and temporary files in Supabase Storage are deleted immediately to conserve free-tier space.
 */

if (!defined('ABSPATH')) {
    exit;
}

class LEMakeNasDbClient {

    private static $instance = null;
    private $active_url = null;
    private $connection_tier = 'cloudflare_tunnel'; // 'cloudflare_tunnel', 'supabase'
    private $is_nas_online = true;
    private $nas_authorization_error = null;

    // Default fallback constants - NO credentials or secrets hardcoded in source
    const DEFAULT_TUNNEL_URL              = 'https://db.lenas.me';
    const DEFAULT_TUNNEL_STORAGE          = 'https://storage.lenas.me';
    const DEFAULT_CF_CLIENT_ID            = '';
    const DEFAULT_CF_CLIENT_SECRET        = '';
    const DEFAULT_SUPABASE_URL            = 'https://ildkkgjrolcjijwfokek.supabase.co';
    const DEFAULT_ANON_KEY                = '';
    const DEFAULT_SERVICE_ROLE_KEY        = '';
    const DEFAULT_SUPABASE_STORAGE_BUCKET = 'make-portal-files';
    const MAX_SUPABASE_STORAGE_BYTES      = 1073741824; // 1 GB (1,073,741,824 bytes)

    public static function get_instance() {
        if (self::$instance === null) {
            self::$instance = new self();
        }
        return self::$instance;
    }

    private function __construct() {
        $this->resolve_active_endpoint();
    }

    /** A Cloudflare HTML denial is a gateway failure; a JSON 401/403 is PostgREST authorization. */
    private function is_gateway_denial($response, $status = null) {
        if (is_wp_error($response)) {
            return false;
        }
        $status = $status === null ? wp_remote_retrieve_response_code($response) : intval($status);
        if ($status !== 403) {
            return false;
        }
        $content_type = strtolower((string) wp_remote_retrieve_header($response, 'content-type'));
        $body = strtolower((string) wp_remote_retrieve_body($response));
        return strpos($content_type, 'text/html') !== false ||
            strpos($body, '<html') !== false ||
            strpos($body, 'cloudflare error 1033') !== false ||
            strpos($body, 'error 1033') !== false;
    }

    /**
     * Resolves the primary Cloudflare Tunnel endpoint with Supabase cloud failover
     */
    public function resolve_active_endpoint($force_recheck = false) {
        $tunnel_url   = get_option('le_make_nas_tunnel_url', self::DEFAULT_TUNNEL_URL);
        $supabase_url = get_option('le_make_supabase_url', self::DEFAULT_SUPABASE_URL);

        // Check 30-second transient cache unless forced
        if (!$force_recheck) {
            $cached_status = get_transient('le_make_nas_online_status');
            if ($cached_status === 'offline') {
                $this->active_url = rtrim($supabase_url, '/');
                $this->connection_tier = 'supabase';
                $this->is_nas_online = false;
                return;
            } elseif ($cached_status === 'online') {
                $this->active_url = rtrim($tunnel_url, '/');
                $this->connection_tier = 'cloudflare_tunnel';
                $this->is_nas_online = true;
                return;
            }
        }

        // Test Cloudflare Tunnel (2.5s timeout)
        $is_tunnel_healthy = $tunnel_url && $this->ping_endpoint($tunnel_url, 2.5, true);

        if ($is_tunnel_healthy) {
            $this->active_url = rtrim($tunnel_url, '/');
            $this->connection_tier = 'cloudflare_tunnel';
            $this->is_nas_online = true;
            set_transient('le_make_nas_online_status', 'online', 30);
            return;
        }

        // NAS is offline / unreachable (Cloudflare Error 1033 / 530 / timeout)
        $this->is_nas_online = false;
        set_transient('le_make_nas_online_status', 'offline', 30);

        // Failover: Supabase Cloud Backup (text-only)
        $this->active_url = rtrim($supabase_url, '/');
        $this->connection_tier = 'supabase';
    }

    public function get_active_url() {
        if (!$this->active_url) {
            $this->resolve_active_endpoint();
        }
        return $this->active_url;
    }

    public function get_connection_tier() {
        return $this->connection_tier;
    }

    public function is_nas_online() {
        return $this->is_nas_online;
    }

    public function get_nas_authorization_error() {
        return $this->nas_authorization_error;
    }

    public function get_cf_id() {
        if (defined('LE_MAKE_CF_CLIENT_ID') && LE_MAKE_CF_CLIENT_ID) {
            return LE_MAKE_CF_CLIENT_ID;
        }
        $env = getenv('LE_MAKE_CF_CLIENT_ID');
        if (!empty($env)) {
            return $env;
        }
        $id = get_option('le_make_cf_client_id');
        return !empty($id) ? $id : self::DEFAULT_CF_CLIENT_ID;
    }

    public function get_cf_secret() {
        if (defined('LE_MAKE_CF_CLIENT_SECRET') && LE_MAKE_CF_CLIENT_SECRET) {
            return LE_MAKE_CF_CLIENT_SECRET;
        }
        $env = getenv('LE_MAKE_CF_CLIENT_SECRET');
        if (!empty($env)) {
            return $env;
        }
        $secret = get_option('le_make_cf_client_secret');
        return !empty($secret) ? $secret : self::DEFAULT_CF_CLIENT_SECRET;
    }

    public function get_service_key() {
        if (defined('LE_MAKE_SUPABASE_SERVICE_KEY') && LE_MAKE_SUPABASE_SERVICE_KEY) {
            return LE_MAKE_SUPABASE_SERVICE_KEY;
        }
        $env = getenv('LE_MAKE_SUPABASE_SERVICE_KEY');
        if (!empty($env)) {
            return $env;
        }
        $service = get_option('le_make_supabase_service_key');
        if (!empty($service)) {
            return $service;
        }
        // Never substitute a publishable/anon key for privileged backend access.
        // Supabase Storage private-object reads and server-side DB operations
        // must fail closed until an actual service credential is configured.
        return self::DEFAULT_SERVICE_ROLE_KEY;
    }

    /** Private site-specific staging directory outside the public web root. */
    public function get_private_staging_dir() {
        $site_key = substr(hash('sha256', function_exists('site_url') ? site_url() : __FILE__), 0, 20);
        $directory = rtrim(sys_get_temp_dir(), DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . 'le-make-private-' . $site_key;
        if (!is_dir($directory) && !wp_mkdir_p($directory)) {
            return '';
        }
        @chmod($directory, 0700);
        return realpath($directory) ?: '';
    }

    /** Encrypt offline staged attachments with a key derived from WordPress auth salts. */
    public function encrypt_private_staging_payload($plain_text) {
        if (!function_exists('openssl_encrypt') || !function_exists('random_bytes') || !function_exists('wp_salt')) {
            return new WP_Error('staging_encryption_unavailable', 'Authenticated file encryption is unavailable on this WordPress server.');
        }
        $salt = wp_salt('auth');
        if (!is_string($salt) || $salt === '') return new WP_Error('staging_encryption_key_missing', 'WordPress authentication salts are not configured.');
        $iv = random_bytes(12);
        $tag = '';
        $key = hash_hmac('sha256', 'le-make-private-staging-v1', $salt, true);
        $ciphertext = openssl_encrypt($plain_text, 'aes-256-gcm', $key, OPENSSL_RAW_DATA, $iv, $tag);
        if ($ciphertext === false || strlen($tag) !== 16) return new WP_Error('staging_encryption_failed', 'Could not encrypt the offline file buffer.');
        return "LEWP1" . $iv . $tag . $ciphertext;
    }

    /** Decrypt current encrypted stage files; allow older private raw buffers to drain. */
    public function decrypt_private_staging_payload($stored_bytes) {
        if (!is_string($stored_bytes)) return new WP_Error('staging_file_unreadable', 'The staged attachment could not be read.');
        if (substr($stored_bytes, 0, 5) !== 'LEWP1') return $stored_bytes;
        if (!function_exists('openssl_decrypt') || !function_exists('wp_salt') || strlen($stored_bytes) < 33) {
            return new WP_Error('staging_decryption_unavailable', 'The encrypted offline file cannot be decrypted on this server.');
        }
        $salt = wp_salt('auth');
        if (!is_string($salt) || $salt === '') return new WP_Error('staging_encryption_key_missing', 'WordPress authentication salts are not configured.');
        $iv = substr($stored_bytes, 5, 12);
        $tag = substr($stored_bytes, 17, 16);
        $ciphertext = substr($stored_bytes, 33);
        $key = hash_hmac('sha256', 'le-make-private-staging-v1', $salt, true);
        $plain = openssl_decrypt($ciphertext, 'aes-256-gcm', $key, OPENSSL_RAW_DATA, $iv, $tag);
        return $plain === false ? new WP_Error('staging_decryption_failed', 'Encrypted offline file authentication failed.') : $plain;
    }

    public function get_anon_key() {
        if (defined('LE_MAKE_ANON_KEY') && LE_MAKE_ANON_KEY) {
            return LE_MAKE_ANON_KEY;
        }
        $env = getenv('LE_MAKE_ANON_KEY');
        if (!empty($env)) {
            return $env;
        }
        $anon = get_option('le_make_anon_key');
        return !empty($anon) ? $anon : self::DEFAULT_ANON_KEY;
    }

    public function get_nas_token() {
        if (defined('LE_MAKE_NAS_JWT_TOKEN') && LE_MAKE_NAS_JWT_TOKEN) {
            return LE_MAKE_NAS_JWT_TOKEN;
        }
        $env = getenv('LE_MAKE_NAS_JWT_TOKEN');
        if (!empty($env)) {
            return $env;
        }
        $token = get_option('le_make_nas_jwt_token');
        if (empty($token)) {
            return '';
        }
        if (strpos($token, 'enc:v1:') !== 0) {
            // Preserve compatibility with tokens provisioned before encrypted settings were added.
            return $token;
        }
        if (!function_exists('wp_salt') || !function_exists('openssl_decrypt')) {
            return '';
        }
        $key_material = wp_salt('auth') . wp_salt('secure_auth');
        $payload = base64_decode(substr($token, 7), true);
        if ($key_material === '' || !is_string($payload) || strlen($payload) <= 28) {
            return '';
        }
        $nonce = substr($payload, 0, 12);
        $tag = substr($payload, 12, 16);
        $ciphertext = substr($payload, 28);
        $key = hash('sha256', $key_material, true);
        $decrypted = openssl_decrypt($ciphertext, 'aes-256-gcm', $key, OPENSSL_RAW_DATA, $nonce, $tag);
        return is_string($decrypted) ? $decrypted : '';
    }

    /**
     * Sanitizes sensitive data from log payloads and error outputs
     */
    public static function sanitize_log_data($data) {
        if (!is_array($data)) {
            return $data;
        }
        $sensitive_keys = array('customer_phone', 'customer_email', 'receiver_phone', 'password', 'token', 'apikey', 'service_role_key', 'secret');
        $sanitized = array();
        foreach ($data as $k => $v) {
            if (is_string($k) && in_array(strtolower($k), $sensitive_keys, true)) {
                $sanitized[$k] = '[REDACTED]';
            } elseif (is_array($v)) {
                $sanitized[$k] = self::sanitize_log_data($v);
            } else {
                $sanitized[$k] = $v;
            }
        }
        return $sanitized;
    }

    public function request_supabase($endpoint, $method = 'GET', $body = null, $headers = array()) {
        $supabase_url = rtrim(get_option('le_make_supabase_url', self::DEFAULT_SUPABASE_URL), '/');
        $url = $supabase_url . '/rest/v1/' . ltrim($endpoint, '/');
        
        $service_key = $this->get_service_key();
        if (empty($service_key)) {
            return new WP_Error('missing_supabase_key', 'Supabase credentials are not configured.');
        }
        $req_headers = array_merge(array(
            'Accept'        => 'application/json',
            'Content-Type'  => 'application/json',
            'Prefer'        => 'return=representation',
            'apikey'        => $service_key,
            'Authorization' => 'Bearer ' . $service_key
        ), $headers);

        $args = array(
            'method'    => $method,
            'timeout'   => 15,
            'headers'   => $req_headers,
            'sslverify' => true
        );

        if ($body !== null) {
            $args['body'] = is_string($body) ? $body : json_encode($body);
        }

        $res = wp_remote_request($url, $args);
        if (is_wp_error($res)) {
            return $res;
        }

        $status = wp_remote_retrieve_response_code($res);
        $res_body = wp_remote_retrieve_body($res);
        $decoded = json_decode($res_body, true);

        if ($status >= 400) {
            $msg = isset($decoded['message']) ? $decoded['message'] : 'Supabase error (' . $status . ')';
            return new WP_Error('supabase_error_' . $status, $msg, $decoded);
        }

        return $decoded;
    }

    /**
     * Validates a PostgREST JWT structure, expiration, and non-anonymous role claim.
     * Fails closed if the JWT is missing, malformed, expired, or carries an anon role.
     */
    public static function validate_nas_jwt($token) {
        if (!is_string($token) || trim($token) === '') {
            return new WP_Error('nas_jwt_missing', 'TrueNAS database JWT is not configured.');
        }
        $parts = explode('.', trim($token));
        if (count($parts) !== 3) {
            return new WP_Error('nas_jwt_malformed', 'TrueNAS database JWT is malformed.');
        }
        $payload_b64 = strtr($parts[1], '-_', '+/');
        $pad = strlen($payload_b64) % 4;
        if ($pad > 0) {
            $payload_b64 .= str_repeat('=', 4 - $pad);
        }
        $decoded = json_decode(base64_decode($payload_b64, true), true);
        if (!is_array($decoded)) {
            return new WP_Error('nas_jwt_malformed', 'TrueNAS database JWT payload could not be decoded.');
        }
        $role = strtolower(trim((string) ($decoded['role'] ?? '')));
        if ($role === '' || in_array($role, array('anon', 'web_anon', 'public'), true)) {
            return new WP_Error('nas_jwt_invalid_role', 'TrueNAS database JWT must not use an anonymous role.');
        }
        if (isset($decoded['exp'])) {
            $exp = intval($decoded['exp']);
            if ($exp <= (time() - 30)) {
                return new WP_Error('nas_jwt_expired', 'TrueNAS database JWT has expired.');
            }
        }
        return $decoded;
    }

    public static function is_approved_cloudflare_tunnel_url($url, $allowed_hosts = array('db.lenas.me', 'storage.lenas.me')) {
        if (empty($url) || !is_string($url)) return false;
        $trimmed = trim($url);
        if ($trimmed === '' || $trimmed !== $url) return false;
        $parts = function_exists('wp_parse_url') ? wp_parse_url($trimmed) : parse_url($trimmed);
        if (!is_array($parts)) return false;
        $scheme = isset($parts['scheme']) ? strtolower($parts['scheme']) : '';
        if ($scheme !== 'https') return false;
        if (!empty($parts['user']) || !empty($parts['pass'])) return false;
        $host = isset($parts['host']) ? strtolower($parts['host']) : '';
        if ($host === '') return false;
        if (isset($parts['port']) && intval($parts['port']) !== 443) return false;
        $allowed_lower = array_map('strtolower', (array) $allowed_hosts);
        return in_array($host, $allowed_lower, true);
    }

    public function get_approved_cf_headers($url, $allowed_hosts = array('db.lenas.me', 'storage.lenas.me')) {
        if (!self::is_approved_cloudflare_tunnel_url($url, $allowed_hosts)) {
            return array();
        }
        $headers = array();
        $cf_id = trim((string) $this->get_cf_id());
        $cf_secret = trim((string) $this->get_cf_secret());
        if ($cf_id !== '') $headers['CF-Access-Client-Id'] = $cf_id;
        if ($cf_secret !== '') $headers['CF-Access-Client-Secret'] = $cf_secret;
        return $headers;
    }

    private static function is_loopback_url($url) {
        $parts = function_exists('wp_parse_url') ? wp_parse_url((string) $url) : parse_url((string) $url);
        $host = strtolower((string) ($parts['host'] ?? ''));
        return in_array($host, array('127.0.0.1', 'localhost', '::1', 'host.docker.internal'), true);
    }

    public function request_nas($endpoint, $method = 'GET', $body = null, $headers = array()) {
        $tunnel_url = rtrim(get_option('le_make_nas_tunnel_url', self::DEFAULT_TUNNEL_URL), '/');
        $url = $tunnel_url . '/' . ltrim($endpoint, '/');

        $nas_jwt = $this->get_nas_token();
        if (!isset($headers['Authorization'])) {
            $jwt_check = self::validate_nas_jwt($nas_jwt);
            if (is_wp_error($jwt_check)) {
                $this->nas_authorization_error = $jwt_check->get_error_message();
                return $jwt_check;
            }
        }

        $req_headers = array_merge(
            array(
                'Accept'       => 'application/json',
                'Content-Type' => 'application/json',
                'Prefer'       => 'return=representation',
            ),
            $this->get_approved_cf_headers($url, array('db.lenas.me')),
            $headers
        );

        if (!empty($nas_jwt) && !isset($req_headers['Authorization'])) {
            $req_headers['Authorization'] = 'Bearer ' . trim($nas_jwt);
        }

        $args = array(
            'method'    => $method,
            'timeout'   => 10,
            'headers'   => $req_headers,
            'sslverify' => !self::is_loopback_url($url)
        );

        if ($body !== null) {
            $args['body'] = is_string($body) ? $body : json_encode($body);
        }

        $res = wp_remote_request($url, $args);
        if (is_wp_error($res)) {
            $this->is_nas_online = false;
            set_transient('le_make_nas_online_status', 'offline', 30);
            return $res;
        }

        $status = wp_remote_retrieve_response_code($res);
        $res_body = wp_remote_retrieve_body($res);
        $decoded = json_decode($res_body, true);

        $gateway_denial = $this->is_gateway_denial($res, $status);
        if ($status === 401 || ($status === 403 && !$gateway_denial)) {
            $this->is_nas_online = true;
            $this->nas_authorization_error = isset($decoded['message']) ? sanitize_text_field($decoded['message']) : 'NAS database authorization rejected (' . intval($status) . ').';
            set_transient('le_make_nas_online_status', 'online', 30);
        } elseif ($gateway_denial || $status === 0 || $status >= 500) {
            $this->is_nas_online = false;
            set_transient('le_make_nas_online_status', 'offline', 30);
        } else {
            $this->is_nas_online = true;
            $this->nas_authorization_error = null;
            set_transient('le_make_nas_online_status', 'online', 30);
            update_option('le_make_last_successful_sync_at', gmdate('c'));
        }

        if ($status >= 400) {
            $msg = isset($decoded['message']) ? $decoded['message'] : 'NAS error (' . $status . ')';
            return new WP_Error('nas_error_' . $status, $msg, $decoded);
        }

        return $decoded;
    }

    /**
     * Request app data through TrueNAS PostgREST (authoritative ERP database).
     * Never silently falls back to Supabase for auth or write operations.
     */
    public function request_portal_data($endpoint, $method = 'GET', $body = null, $headers = array()) {
        return $this->request_nas($endpoint, $method, $body, $headers);
    }

    private function ping_endpoint($url, $timeout = 2.5, $is_tunnel = true) {
        $args = array(
            'timeout'     => $timeout,
            'redirection' => 1,
            'httpversion' => '1.1',
            'headers'     => array('Accept' => 'application/json'),
            'sslverify'   => !self::is_loopback_url($url)
        );

        if ($is_tunnel) {
            $args['headers'] = array_merge($args['headers'], $this->get_approved_cf_headers($url, array('db.lenas.me')));
        }
        $nas_jwt = $this->get_nas_token();
        if (!empty($nas_jwt)) {
            $args['headers']['Authorization'] = 'Bearer ' . trim($nas_jwt);
        }

        $res = wp_remote_get(rtrim($url, '/') . '/make_products?select=id&limit=1', $args);
        if (is_wp_error($res)) {
            return false;
        }

        $code = wp_remote_retrieve_response_code($res);
        // Any PostgREST 4xx proves the service answered, including auth rejection.
        // HTML 403 is a Cloudflare access/gateway denial and does not prove the origin is reachable.
        return ($code >= 200 && $code < 500 && !$this->is_gateway_denial($res, $code));
    }

    /**
     * Authoritative TrueNAS PostgREST request helper.
     * Fails closed when TrueNAS is unreachable or credentials are invalid rather than
     * silently serving or mutating stale Supabase data.
     */
    private function request($endpoint, $method = 'GET', $body = null, $headers = array()) {
        return $this->request_nas($endpoint, $method, $body, $headers);
    }

    /**
     * Sanitizes sensitive fields for users based on role.
     * Strictly conceals cost price fields from Salespersons and unauthorized roles.
     * Only Administrator and Furniture Designer can view cost prices.
     * Factory Manager can view cost prices, but sale prices are strictly hidden.
     * Salesperson can view sale prices, but cost prices are strictly hidden.
     */
    public function sanitize_for_role($data, $user = null) {
        if (!$user) {
            $user = wp_get_current_user();
        }

        $roles = (array)$user->roles;
        $is_admin = user_can($user, 'administrator') || user_can($user, 'manage_options');
        $is_designer = in_array('make_designer', $roles, true) || user_can($user, 'set_make_pricing');
        $is_factory_manager = in_array('factory_manager', $roles, true) || in_array('make_factory_manager', $roles, true) || user_can($user, 'update_production_status');
        $is_salesperson = in_array('make_salesperson', $roles, true) || in_array('salesperson', $roles, true) || in_array('salesman', $roles, true) || in_array('sales', $roles, true) || user_can($user, 'create_make_orders') || user_can($user, 'approve_make_orders');

        // Admins and Designers see full cost and sale pricing
        if ($is_admin || $is_designer) {
            return $data;
        }

        // Factory Manager sees cost prices, but SALE prices must be strictly stripped!
        if ($is_factory_manager) {
            return $this->strip_drawing_fields($this->strip_sale_fields($data), 'product_drawing_url');
        }

        // Sales roles can receive customer-facing drawings, but never production files.
        $scrubbed = $this->strip_drawing_fields($this->strip_cost_fields($data), 'blueprint_url');
        return $is_salesperson ? $scrubbed : $this->strip_drawing_fields($scrubbed, 'product_drawing_url');
    }

    /** Remove a drawing category recursively before it leaves the server. */
    public function strip_drawing_fields($data, $field) {
        if (!is_array($data)) return $data;
        $scrubbed = array();
        foreach ($data as $key => $value) {
            if (is_string($key) && strtolower($key) === strtolower($field)) continue;
            $scrubbed[$key] = is_array($value) ? $this->strip_drawing_fields($value, $field) : $value;
        }
        return $scrubbed;
    }

    /**
     * Recursively scrubs all sale-related fields from data arrays/objects
     */
    public function strip_sale_fields($data) {
        if (!is_array($data)) {
            return $data;
        }

        $sale_keys = array(
            'sale_price',
            'item_sale_price',
            'unit_sale_price',
            'total_sale_price',
            'final_price',
            'final_item_price',
            'custom_price',
            'base_price',
            'price',
            'discount_amount',
            'discount_value',
            'discount_type'
        );

        $scrubbed = array();
        foreach ($data as $k => $v) {
            if (is_string($k) && in_array(strtolower($k), $sale_keys, true)) {
                continue;
            }

            if (is_array($v)) {
                $scrubbed[$k] = $this->strip_sale_fields($v);
            } elseif (is_string($v) && ($k === 'order_data' || $k === 'custom_details')) {
                $decoded = json_decode($v, true);
                if (is_array($decoded)) {
                    $scrubbed[$k] = json_encode($this->strip_sale_fields($decoded));
                } else {
                    $scrubbed[$k] = $v;
                }
            } else {
                $scrubbed[$k] = $v;
            }
        }

        return $scrubbed;
    }

    /**
     * Recursively scrubs all cost-related fields from data arrays/objects
     */
    public function strip_cost_fields($data) {
        if (!is_array($data)) {
            return $data;
        }

        $cost_keys = array(
            'cost_price',
            'item_cost_price',
            'purchase_price',
            'unit_cost_price',
            'total_cost_price',
            'estimated_cost_price'
        );

        $scrubbed = array();
        foreach ($data as $k => $v) {
            if (is_string($k) && in_array(strtolower($k), $cost_keys, true)) {
                continue;
            }

            if (is_array($v)) {
                $scrubbed[$k] = $this->strip_cost_fields($v);
            } elseif (is_string($v) && ($k === 'order_data' || $k === 'custom_details')) {
                // Handle JSON encoded order data inside version snapshots or offline backup
                $decoded = json_decode($v, true);
                if (is_array($decoded)) {
                    $scrubbed[$k] = json_encode($this->strip_cost_fields($decoded));
                } else {
                    $scrubbed[$k] = $v;
                }
            } else {
                $scrubbed[$k] = $v;
            }
        }

        return $scrubbed;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // PRODUCT CATALOG QUERIES (WITH CLOUD TEXT BACKUP FALLBACK)
    // ─────────────────────────────────────────────────────────────────────────

    public function get_active_products($search = '') {
        $products = array();

        // 1. If NAS is online, query make_products with full category, specs, sizes, and colors relations
        if ($this->connection_tier === 'cloudflare_tunnel') {
            $endpoint = 'make_products?is_active=eq.true&select=*,category_rel:make_product_categories(id,name,code),specifications:make_product_specifications(*),sizes:make_product_sizes(*),colors:make_product_colors(*)&order=created_at.desc';
            $res = $this->request($endpoint, 'GET');

            if (is_wp_error($res) || !is_array($res) || empty($res)) {
                // Fallback without category_rel embed if relation alias differs
                $fallback_endpoint = 'make_products?is_active=eq.true&select=*,specifications:make_product_specifications(*),sizes:make_product_sizes(*),colors:make_product_colors(*)&order=created_at.desc';
                $res = $this->request($fallback_endpoint, 'GET');
            }

            if (!is_wp_error($res) && is_array($res) && !empty($res)) {
                $products = $res;
            }
        }

        // 2. If NAS is offline or returned empty/error, fallback to Supabase make_products
        if (empty($products)) {
            $endpoint = 'make_products?is_active=eq.true&select=*,category_rel:make_product_categories(id,name,code),specifications:make_product_specifications(*),sizes:make_product_sizes(*),colors:make_product_colors(*)&order=created_at.desc';
            $res = $this->request_supabase($endpoint, 'GET');

            if (is_wp_error($res) || !is_array($res) || empty($res)) {
                $fallback_endpoint = 'make_products?is_active=eq.true&select=*,specifications:make_product_specifications(*),sizes:make_product_sizes(*),colors:make_product_colors(*)&order=created_at.desc';
                $res = $this->request_supabase($fallback_endpoint, 'GET');
            }

            if (!is_wp_error($res) && is_array($res) && !empty($res)) {
                $products = $res;
            }
        }

        // 3. Fallback to base 'products' table on Supabase if make_products is empty
        if (empty($products)) {
            $endpoint = 'products?is_active=eq.true&select=*&order=created_at.desc&limit=50';
            $res = $this->request($endpoint, 'GET');
            if (!is_wp_error($res) && is_array($res)) {
                $mapped = array();
                foreach ($res as $row) {
                    $mapped[] = array(
                        'id'             => $row['id'],
                        'product_code'   => $row['sku'] ?: $row['product_code'] ?: ('PRD-' . $row['id']),
                        'product_name'   => $row['name'] ?: 'Furniture Item',
                        'description'    => $row['description'] ?: '',
                        'main_image'     => $row['image_path'] ?: '',
                        'purchase_price' => $row['purchase_price'] ?? 0,
                        'selling_price'  => $row['selling_price'] ?? 0,
                        'is_active'      => true,
                        'specifications' => array(),
                        'sizes'          => array(),
                        'colors'         => array(),
                        'is_cloud_backup'=> true
                    );
                }
                $products = $mapped;
            }
        }

        // 4. Perform comprehensive multi-word matching across all attributes if search term is provided
        if (!empty($products) && !empty(trim($search))) {
            $products = $this->filter_products_by_search($products, $search);
        }

        return $this->sanitize_for_role($products);
    }

    /**
     * Filters products using multi-word matching across:
     * - name, model/code, description
     * - category (legacy and joined make_product_categories)
     * - specifications (spec_name, spec_code, spec_details, material, finish)
     * - sizes (size_label, length, width, height, diameter, unit)
     * - colors (color_name, color_code, finish)
     */
    public function filter_products_by_search($products, $query) {
        $tokens = array_filter(preg_split('/\s+/', strtolower(trim($query))));
        if (empty($tokens)) {
            return $products;
        }

        $filtered = array();
        foreach ($products as $p) {
            $searchable_parts = array(
                $p['product_name'] ?? '',
                $p['product_code'] ?? '',
                $p['category'] ?? '',
                $p['category_rel']['name'] ?? '',
                $p['category_rel']['code'] ?? '',
                $p['description'] ?? '',
            );

            // Specifications
            if (!empty($p['specifications']) && is_array($p['specifications'])) {
                foreach ($p['specifications'] as $sp) {
                    $searchable_parts[] = $sp['spec_name'] ?? '';
                    $searchable_parts[] = $sp['spec_code'] ?? '';
                    $searchable_parts[] = $sp['spec_details'] ?? '';
                    $searchable_parts[] = $sp['material'] ?? '';
                    $searchable_parts[] = $sp['finish'] ?? '';
                }
            }

            // Sizes & Dimensions
            if (!empty($p['sizes']) && is_array($p['sizes'])) {
                foreach ($p['sizes'] as $sz) {
                    $searchable_parts[] = $sz['size_label'] ?? '';
                    $searchable_parts[] = $sz['length'] ?? '';
                    $searchable_parts[] = $sz['width'] ?? '';
                    $searchable_parts[] = $sz['height'] ?? '';
                    $searchable_parts[] = $sz['diameter'] ?? '';
                    $searchable_parts[] = $sz['unit'] ?? '';
                    if (!empty($sz['length']) && !empty($sz['width'])) {
                        $searchable_parts[] = $sz['length'] . 'x' . $sz['width'];
                        $searchable_parts[] = $sz['length'] . ' x ' . $sz['width'];
                    }
                }
            }

            // Colors & Finishes
            if (!empty($p['colors']) && is_array($p['colors'])) {
                foreach ($p['colors'] as $cl) {
                    $searchable_parts[] = $cl['color_name'] ?? '';
                    $searchable_parts[] = $cl['color_code'] ?? '';
                    $searchable_parts[] = $cl['finish'] ?? '';
                }
            }

            $haystack = strtolower(implode(' ', array_filter($searchable_parts)));

            // Multi-word search: all tokens must match
            $all_matched = true;
            foreach ($tokens as $token) {
                if (strpos($haystack, $token) === false) {
                    $all_matched = false;
                    break;
                }
            }

            if ($all_matched) {
                $filtered[] = $p;
            }
        }

        return $filtered;
    }

    /**
     * Resolves an existing customer in billing_customers or creates a new one.
     * Prevents duplicate customer records.
     * Customer phone is optional (no fake phone generation).
     */
    public function resolve_or_create_customer($customer_name, $customer_phone = null, $customer_email = null, $shipping_address = null) {
        $clean_name = sanitize_text_field($customer_name ?: '');
        $clean_phone = !empty($customer_phone) ? sanitize_text_field($customer_phone) : null;
        $clean_email = !empty($customer_email) ? sanitize_email($customer_email) : null;
        $clean_address = !empty($shipping_address) ? sanitize_textarea_field($shipping_address) : null;

        if (empty($clean_name)) {
            return null;
        }

        // Normalize phone for comparison: remove all non-digits, handle +880
        $norm_phone = '';
        if ($clean_phone) {
            $digits = preg_replace('/[^\d+]/', '', $clean_phone);
            if (strpos($digits, '+880') === 0) {
                $norm_phone = '0' . substr($digits, 4);
            } elseif (strpos($digits, '880') === 0 && strlen($digits) >= 13) {
                $norm_phone = '0' . substr($digits, 3);
            } else {
                $norm_phone = $digits;
            }
        }

        // 1. Match by phone if phone is provided and at least 7 digits
        if (!empty($norm_phone) && strlen($norm_phone) >= 7) {
            $endpoint = 'billing_customers?or=(phone.eq.' . rawurlencode($norm_phone) . ',phone.eq.' . rawurlencode($clean_phone) . ')&limit=1';
            $res = $this->request($endpoint, 'GET');
            if (!is_wp_error($res) && is_array($res) && !empty($res)) {
                return $res[0];
            }
        }

        // 2. Match by email if email is provided
        if (!empty($clean_email) && is_email($clean_email)) {
            $endpoint = 'billing_customers?email=ilike.' . rawurlencode($clean_email) . '&limit=1';
            $res = $this->request($endpoint, 'GET');
            if (!is_wp_error($res) && is_array($res) && !empty($res)) {
                return $res[0];
            }
        }

        // 3. Match by name if no phone/email was provided or unique match
        if (empty($norm_phone) && empty($clean_email)) {
            $endpoint = 'billing_customers?name=ilike.' . rawurlencode($clean_name) . '&limit=2';
            $res = $this->request($endpoint, 'GET');
            if (!is_wp_error($res) && is_array($res) && count($res) === 1) {
                return $res[0];
            }
        }

        // 4. No match found -> create new customer record in billing_customers
        $new_customer_payload = array(
            'name'       => $clean_name,
            'phone'      => $norm_phone ?: $clean_phone ?: null,
            'email'      => $clean_email ?: null,
            'address'    => $clean_address ?: null,
            'created_at' => current_time('mysql', 1)
        );

        $create_res = $this->request('billing_customers', 'POST', $new_customer_payload);
        if (!is_wp_error($create_res) && is_array($create_res) && !empty($create_res)) {
            // Mirror to Supabase if primary tier was NAS
            if ($this->connection_tier === 'cloudflare_tunnel') {
                $this->request_supabase('billing_customers', 'POST', $new_customer_payload);
            }
            return $create_res[0];
        }

        return null;
    }

    public function get_product_purchase_history($product_id) {
        $p_id = intval($product_id);
        $endpoint = 'make_order_items?product_id=eq.' . $p_id . '&select=*,order:make_orders(id,order_number,customer_name,status,created_at,delivery_date,target_delivery_date)&order=id.desc';
        
        $res = $this->request($endpoint, 'GET');
        if (is_wp_error($res) || !is_array($res)) {
            return array('total_ordered' => 0, 'customized_count' => 0, 'history' => array());
        }

        $rows = $res;
        $total_qty = 0;
        $customized_qty = 0;
        $history = array();

        foreach ($rows as $row) {
            $qty = intval($row['quantity'] ?? 1);
            $total_qty += $qty;
            if (!empty($row['is_customized'])) {
                $customized_qty += $qty;
            }

            $order = $row['order'] ?? array();
            $history[] = array(
                'order_id'          => $order['id'] ?? $row['order_id'],
                'order_number'      => $order['order_number'] ?? ('#' . ($order['id'] ?? $row['order_id'])),
                'customer_name'     => $order['customer_name'] ?? 'Client',
                'status'            => $order['status'] ?? 'Placed',
                'order_date'        => $order['created_at'] ?? null,
                'target_delivery'   => $order['target_delivery_date'] ?? $order['delivery_date'] ?? null,
                'quantity'          => $qty,
                'is_customized'     => !empty($row['is_customized']),
                'custom_dimensions' => $row['custom_dimensions'] ?? $row['size_label'] ?? 'Standard',
                'color_name'        => $row['color_name'] ?? 'Standard',
                'unit_price'        => $row['item_sale_price'] ?? null
            );
        }

        return array(
            'product_id'        => $p_id,
            'total_ordered'     => $total_qty,
            'customized_count'  => $customized_qty,
            'order_count'       => count($history),
            'history'           => $history
        );
    }

    // ─────────────────────────────────────────────────────────────────────────
    // ORDER MANAGEMENT QUERIES (DUAL-TIER & OFFLINE RESILIENT)
    // ─────────────────────────────────────────────────────────────────────────

    public function get_salesperson_orders($salesperson_id = null, $status = '') {
        $current_user = wp_get_current_user();
        $is_admin = user_can($current_user, 'administrator') || user_can($current_user, 'manage_options');
        $is_designer = in_array('make_designer', (array)$current_user->roles, true);

        // 1. If NAS is online, query NAS PostgREST
        if ($this->connection_tier === 'cloudflare_tunnel') {
            $endpoint = 'make_orders?select=*,items:make_order_items(*),updates:make_order_updates(*)&order=created_at.desc';
            if ($salesperson_id && !$is_admin && !$is_designer) {
                $endpoint .= '&salesman_id=eq.' . intval($salesperson_id);
            }
            if (!empty($status) && $status !== 'All') {
                $endpoint .= '&status=eq.' . rawurlencode($status);
            }

            $res = $this->request($endpoint, 'GET');
            if (!is_wp_error($res) && is_array($res)) {
                return $this->sanitize_for_role($res, $current_user);
            }
        }

        // 2. Failover: Query Supabase make_orders (reads both direct columns & custom_details)
        $endpoint = 'make_orders?select=*,items:make_order_items(*),updates:make_order_updates(*)&order=created_at.desc';
        if ($salesperson_id && !$is_admin && !$is_designer) {
            $endpoint .= '&salesman_id=eq.' . intval($salesperson_id);
        }
        if (!empty($status) && $status !== 'All') {
            $endpoint .= '&status=eq.' . rawurlencode($status);
        }

        $res = $this->request_supabase($endpoint, 'GET');
        if (is_wp_error($res) || !is_array($res)) {
            // If relational embed fails on Supabase, query base table
            $simple_endpoint = 'make_orders?select=*&order=created_at.desc';
            if ($salesperson_id && !$is_admin && !$is_designer) {
                $simple_endpoint .= '&salesman_id=eq.' . intval($salesperson_id);
            }
            if (!empty($status) && $status !== 'All') {
                $simple_endpoint .= '&status=eq.' . rawurlencode($status);
            }
            $res = $this->request_supabase($simple_endpoint, 'GET');
        }

        if (is_wp_error($res) || !is_array($res)) {
            return array();
        }

        // Unpack custom_details JSON if present to normalize structure
        $normalized = array();
        foreach ($res as $row) {
            $details = !empty($row['custom_details']) 
                ? (is_string($row['custom_details']) ? json_decode($row['custom_details'], true) : $row['custom_details']) 
                : array();

            $row['order_number']            = $row['order_number'] ?? $details['order_number'] ?? ('#' . $row['id']);
            $row['reference_bill_no']       = $row['reference_bill_no'] ?? $details['reference_bill_no'] ?? '';
            $row['target_delivery_days']    = $row['target_delivery_days'] ?? $details['target_delivery_days'] ?? null;
            $row['customer_name']           = $row['customer_name'] ?? $details['customer_name'] ?? 'Client';
            $row['customer_phone']          = $row['customer_phone'] ?? $details['customer_phone'] ?? '';
            $row['customer_email']          = $row['customer_email'] ?? $details['customer_email'] ?? '';
            $row['shipping_address']        = $row['shipping_address'] ?? $details['shipping_address'] ?? $row['delivery_address'] ?? '';
            $row['delivery_address']        = $row['shipping_address'];
            $row['location_landmark']       = $row['location_landmark'] ?? $details['location_landmark'] ?? '';
            $row['receiver_name']           = $row['receiver_name'] ?? $details['receiver_name'] ?? '';
            $row['receiver_phone']          = $row['receiver_phone'] ?? $details['receiver_phone'] ?? '';
            $row['target_delivery_date']    = $row['target_delivery_date'] ?? $details['target_delivery_date'] ?? $row['delivery_date'] ?? null;
            $row['requested_delivery_date'] = $row['requested_delivery_date'] ?? $details['requested_delivery_date'] ?? null;
            $row['cost_price']              = $row['cost_price'] ?? $details['cost_price'] ?? 0;
            $row['sale_price']              = $row['sale_price'] ?? $details['sale_price'] ?? $row['custom_price'] ?? null;
            
            if (empty($row['items']) && !empty($details['items'])) {
                $row['items'] = $details['items'];
            }
            if (empty($row['updates']) && !empty($details['updates'])) {
                $row['updates'] = $details['updates'];
            }
            $row['approval_status']         = $row['approval_status'] ?? $details['approval_status'] ?? 'awaiting_designer';
            $row['current_version']         = $row['current_version'] ?? $details['current_version'] ?? 1;
            $row['is_cloud_backup']         = true;

            $normalized[] = $row;
        }

        return $this->sanitize_for_role($normalized, $current_user);
    }

    public function get_order_by_id($order_id) {
        $endpoint = 'make_orders?id=eq.' . intval($order_id) . '&select=*,items:make_order_items(*)';
        $res = $this->request($endpoint, 'GET');
        if (is_wp_error($res)) {
            return $res;
        }
        $order = !empty($res) ? $res[0] : null;
        if ($order && !empty($order['custom_details']) && empty($order['items'])) {
            $details = is_string($order['custom_details']) ? json_decode($order['custom_details'], true) : $order['custom_details'];
            $order['items'] = $details['items'] ?? array();
        }
        return $this->sanitize_for_role($order);
    }

    private function preserve_nullable_price($value) {
        return ($value !== null && $value !== '' && is_numeric($value)) ? floatval($value) : null;
    }

    private function rollback_created_order_on_nas($order_id) {
        $order_id = intval($order_id);
        if ($order_id <= 0) return;
        foreach (array('make_order_items', 'make_order_payments', 'make_order_updates') as $table) {
            $this->request_nas($table . '?order_id=eq.' . $order_id, 'DELETE');
        }
        $this->request_nas('make_orders?id=eq.' . $order_id, 'DELETE');
    }

    /**
     * Creates an order directly on TrueNAS PostgreSQL (authoritative ERP database).
     * Enforces idempotency via outbox_operation_id / idempotency_key and order_number.
     * Fails closed with observable pending/failed queue entry if TrueNAS is unreachable.
     */
    public function create_order($order_data, $items = array()) {
        $idempotency_key = !empty($order_data['idempotency_key'])
            ? sanitize_text_field($order_data['idempotency_key'])
            : (!empty($order_data['outbox_operation_id']) ? sanitize_text_field($order_data['outbox_operation_id']) : null);

        $order_number = !empty($order_data['order_number'])
            ? sanitize_text_field($order_data['order_number'])
            : ('MAKE-' . date('Y') . '-' . wp_rand(100000, 999999));

        $target_date = !empty($order_data['target_delivery_date']) 
            ? sanitize_text_field($order_data['target_delivery_date']) 
            : (!empty($order_data['delivery_date']) ? sanitize_text_field($order_data['delivery_date']) : null);
        $req_date = !empty($order_data['requested_delivery_date']) 
            ? sanitize_text_field($order_data['requested_delivery_date']) 
            : null;
        $ref_bill = !empty($order_data['reference_bill_no']) ? sanitize_text_field($order_data['reference_bill_no']) : null;
        $delivery_days = !empty($order_data['target_delivery_days']) ? intval($order_data['target_delivery_days']) : null;

        // Resolve or create customer in billing_customers without duplicate records
        $cust_name = sanitize_text_field($order_data['customer_name'] ?? '');
        $cust_phone = !empty($order_data['customer_phone']) ? sanitize_text_field($order_data['customer_phone']) : null;
        $cust_email = !empty($order_data['customer_email']) ? sanitize_email($order_data['customer_email']) : null;
        $cust_address = !empty($order_data['shipping_address']) ? sanitize_textarea_field($order_data['shipping_address']) : null;

        $resolved_customer = $this->resolve_or_create_customer($cust_name, $cust_phone, $cust_email, $cust_address);
        $customer_id = !empty($resolved_customer['id']) ? intval($resolved_customer['id']) : (!empty($order_data['customer_id']) ? intval($order_data['customer_id']) : null);

        $invoice_attachments = !empty($order_data['invoice_attachment_urls']) ? array_values(array_filter((array)$order_data['invoice_attachment_urls'])) : array();
        $pdf_attachments = !empty($order_data['pdf_urls']) ? array_values(array_filter((array)$order_data['pdf_urls'])) : $invoice_attachments;

        $salesman_id = !empty($order_data['salesman_id']) ? intval($order_data['salesman_id']) : null;
        if ($salesman_id !== null) {
            $user_check = $this->request_nas('users?id=eq.' . $salesman_id . '&select=id&limit=1', 'GET');
            if (is_wp_error($user_check) || empty($user_check)) {
                $salesman_id = null;
            }
        }

        // Preserve Product 2331 quarantine if present in items
        $contains_2331 = false;
        if (is_array($items)) {
            foreach ($items as $it_check) {
                if ((string)($it_check['product_code'] ?? '') === '2331' || strpos((string)($it_check['product_name'] ?? ''), '2331') !== false) {
                    $contains_2331 = true;
                    break;
                }
            }
        }

        $sale_price_val = $this->preserve_nullable_price($order_data['sale_price'] ?? null);
        $final_price_val = isset($order_data['final_price']) && $order_data['final_price'] !== ''
            ? $this->preserve_nullable_price($order_data['final_price'])
            : $sale_price_val;

        $payload = array(
            'order_number'            => $order_number,
            'reference_bill_no'       => $ref_bill,
            'target_delivery_days'    => $delivery_days,
            'furniture_name'          => sanitize_text_field($order_data['furniture_name']),
            'description'             => sanitize_textarea_field($order_data['description'] ?? ''),
            'quantity'                => intval($order_data['quantity'] ?? 1),
            'priority'                => sanitize_text_field($order_data['priority'] ?? 'Normal'),
            'delivery_date'           => $target_date,
            'target_delivery_date'    => $target_date,
            'requested_delivery_date' => $req_date,
            'designer_name'           => sanitize_text_field($order_data['designer_name'] ?? 'Designer Review'),
            'salesman_id'             => $salesman_id,
            'salesperson_name'        => sanitize_text_field($order_data['salesperson_name'] ?? ''),
            'status'                  => $contains_2331 ? 'Awaiting Pricing Review' : 'Placed',
            'current_stage'           => 'Work in process',
            'approval_status'         => $contains_2331 ? 'pending_pricing_review' : 'awaiting_designer',
            'current_version'         => 1,
            'customer_id'             => $customer_id,
            'customer_name'           => $cust_name,
            'customer_phone'          => $cust_phone,
            'customer_email'          => $cust_email ?: '',
            'shipping_address'        => $cust_address ?: '',
            'delivery_address'        => $cust_address ?: '',
            'location_landmark'       => sanitize_text_field($order_data['location_landmark'] ?? ''),
            'receiver_name'           => sanitize_text_field($order_data['receiver_name'] ?? ''),
            'receiver_phone'          => sanitize_text_field($order_data['receiver_phone'] ?? ''),
            'special_instructions'    => sanitize_textarea_field($order_data['special_instructions'] ?? ''),
            'cost_price'              => $contains_2331 ? null : $this->preserve_nullable_price($order_data['cost_price'] ?? 0),
            'sale_price'              => $sale_price_val,
            'discount_type'           => !empty($order_data['discount_type']) ? sanitize_text_field($order_data['discount_type']) : null,
            'discount_value'          => isset($order_data['discount_value']) && $order_data['discount_value'] !== '' ? floatval($order_data['discount_value']) : null,
            'discount_amount'         => floatval($order_data['discount_amount'] ?? 0),
            'final_price'             => $final_price_val,
            'money_received'          => floatval($order_data['money_received'] ?? 0),
            'amount_due'              => floatval($order_data['amount_due'] ?? 0),
            'payment_status'          => sanitize_text_field($order_data['payment_status'] ?? 'unpaid'),
            'production_hold'         => $contains_2331 ? true : !empty($order_data['production_hold']),
            'hold_reason'             => $contains_2331
                ? 'Product 2331 unverified source cost anomaly quarantined; requires administrative pricing review before approval.'
                : (!empty($order_data['hold_reason']) ? sanitize_text_field($order_data['hold_reason']) : null),
            'admin_approval_status'   => $contains_2331 ? 'pending_review' : sanitize_text_field($order_data['admin_approval_status'] ?? 'none'),
            'invoice_attachment_urls' => $invoice_attachments,
            'pdf_urls'                => $pdf_attachments,
            'is_approved'             => false,
            'created_at'              => current_time('mysql', 1),
            'updated_at'              => current_time('mysql', 1)
        );
        if (!empty($idempotency_key)) {
            $payload['outbox_operation_id'] = $idempotency_key;
        }

        // CANONICAL PRIMARY WRITE: TrueNAS PostgreSQL is the sole authoritative ERP database.
        $nas_res = $this->create_order_on_nas($payload, $items);
        if (!is_wp_error($nas_res) && !empty($nas_res['success'])) {
            return array(
                'success'             => true,
                'id'                  => $nas_res['id'],
                'order_number'        => $nas_res['order_number'],
                'deduplicated'        => !empty($nas_res['deduplicated']),
                'status'              => 'persisted',
                'canonical_authority' => 'nas',
                'persisted_canonical' => true,
                'data_source'         => 'nas_primary',
                'idempotency_key'     => $idempotency_key
            );
        }

        $nas_err_code = is_wp_error($nas_res) ? (string) $nas_res->get_error_code() : 'nas_write_failed';
        $nas_err_msg = is_wp_error($nas_res) ? $nas_res->get_error_message() : 'TrueNAS rejected the order write.';
        $is_nas_outage = in_array($nas_err_code, array('nas_error_500', 'nas_error_502', 'nas_error_503', 'nas_error_504', 'http_request_failed', 'db_connection_error'), true);

        if ($is_nas_outage) {
            // Preserve intact business payload in durable recovery queue for replay when TrueNAS returns,
            // and fail closed so callers never mistake an unsynced order for a canonical TrueNAS save.
            $failed_queue = get_option('le_make_durable_failed_orders', array());
            if (!is_array($failed_queue)) $failed_queue = array();
            $already_queued = false;
            foreach ($failed_queue as $entry) {
                if (is_array($entry) && (
                    (!empty($idempotency_key) && ($entry['idempotency_key'] ?? '') === $idempotency_key) ||
                    ($entry['order_number'] ?? '') === $order_number
                )) {
                    $already_queued = true;
                    break;
                }
            }
            if (!$already_queued) {
                $failed_queue[] = array(
                    'order_number'    => $order_number,
                    'idempotency_key' => $idempotency_key,
                    'payload'         => $payload,
                    'items'           => $items,
                    'errors'          => array('nas' => self::sanitize_log_data($nas_err_msg)),
                    'timestamp'       => time(),
                    'status'          => 'PENDING_NAS_RECOVERY'
                );
                update_option('le_make_durable_failed_orders', $failed_queue);
            }
            return new WP_Error(
                'nas_unavailable',
                'TrueNAS ERP database is currently unreachable (' . esc_html($nas_err_msg) . '). Order was NOT confirmed on the server and has been queued for retry.',
                array('status' => 503, 'queued_for_retry' => true, 'order_number' => $order_number, 'idempotency_key' => $idempotency_key)
            );
        }

        return new WP_Error($nas_err_code, 'TrueNAS rejected order creation: ' . $nas_err_msg);
    }

    /**
     * Mirrors an order to TrueNAS NAS storage (secondary replication)
     */
    public function mirror_order_to_nas($payload, $items, $sb_order_id = null) {
        if ($this->connection_tier !== 'cloudflare_tunnel' || !$this->is_nas_online) {
            $this->queue_order_for_nas_mirror($payload, $items);
            return false;
        }
        $result = $this->create_order_on_nas($payload, $items);
        if (is_wp_error($result) && in_array($result->get_error_code(), array('nas_error_401', 'nas_error_403'), true)) {
            // An authorization rejection happens before PostgREST executes the mutation;
            // preserve the cloud-canonical order for retry after NAS credentials are repaired.
            $this->queue_order_for_nas_mirror($payload, $items);
        }
        return $result;
    }

    private function queue_order_for_nas_mirror($payload, $items) {
        $queue = get_option('le_make_pending_orders_to_nas', array());
        $order_number = $payload['order_number'] ?? '';
        foreach ($queue as $queued) {
            if ($order_number && ($queued['payload']['order_number'] ?? '') === $order_number) {
                return;
            }
        }
        $queue[] = array(
            'payload' => self::sanitize_log_data($payload),
            'items'   => self::sanitize_log_data($items),
            'created' => time(),
            'source'  => 'supabase_canonical'
        );
        update_option('le_make_pending_orders_to_nas', $queue);
    }

    /**
     * Writes order directly to TrueNAS PostgREST container with idempotency and rollback safety.
     */
    public function create_order_on_nas($payload, $items = array()) {
        $idempotency_key = !empty($payload['outbox_operation_id']) ? (string) $payload['outbox_operation_id'] : '';
        $order_number = (string) ($payload['order_number'] ?? '');

        // 1. Idempotency lookup by outbox_operation_id (migration 094)
        if ($idempotency_key !== '') {
            $existing = $this->request_nas(
                'make_orders?outbox_operation_id=eq.' . rawurlencode($idempotency_key) . '&select=id,order_number&limit=1',
                'GET'
            );
            if (!is_wp_error($existing) && !empty($existing[0]['id'])) {
                return array(
                    'success'      => true,
                    'id'           => intval($existing[0]['id']),
                    'order_number' => (string) ($existing[0]['order_number'] ?? $order_number),
                    'deduplicated' => true
                );
            }
            // Strip outbox_operation_id cleanly only if database schema does not yet have migration 094
            if (is_wp_error($existing) && stripos($existing->get_error_message(), 'outbox_operation_id') !== false) {
                unset($payload['outbox_operation_id']);
                $idempotency_key = '';
            }
        }

        // 2. Stable order_number duplicate check
        if ($order_number !== '') {
            $by_num = $this->request_nas(
                'make_orders?order_number=eq.' . rawurlencode($order_number) . '&select=id,order_number&limit=1',
                'GET'
            );
            if (is_wp_error($by_num)) {
                return $by_num;
            }
            if (!empty($by_num[0]['id'])) {
                return array(
                    'success'      => true,
                    'id'           => intval($by_num[0]['id']),
                    'order_number' => (string) $by_num[0]['order_number'],
                    'deduplicated' => true
                );
            }
        }

        $order_res = $this->request_nas('make_orders', 'POST', $payload);
        if (is_wp_error($order_res) && $idempotency_key !== '' && stripos($order_res->get_error_message(), 'outbox_operation_id') !== false) {
            unset($payload['outbox_operation_id']);
            $order_res = $this->request_nas('make_orders', 'POST', $payload);
        }
        if (is_wp_error($order_res)) {
            // Recover gracefully if concurrent retry hit unique index (409 Conflict)
            if ($idempotency_key !== '') {
                $existing = $this->request_nas(
                    'make_orders?outbox_operation_id=eq.' . rawurlencode($idempotency_key) . '&select=id,order_number&limit=1',
                    'GET'
                );
                if (!is_wp_error($existing) && !empty($existing[0]['id'])) {
                    return array(
                        'success'      => true,
                        'id'           => intval($existing[0]['id']),
                        'order_number' => (string) ($existing[0]['order_number'] ?? $order_number),
                        'deduplicated' => true
                    );
                }
            }
            return $order_res;
        }

        $created_order = is_array($order_res) && !empty($order_res) ? $order_res[0] : array();
        $order_id = !empty($created_order['id']) ? intval($created_order['id']) : null;
        if (!$order_id) {
            return new WP_Error('nas_order_id_missing', 'Order insert succeeded without returning an order ID.');
        }

        if (!empty($items) && is_array($items)) {
            $items_payload = array();
            foreach ($items as $item) {
                $is_cust = !empty($item['is_customized']);
                $dim_text = $item['dimensions_text'] ?? $item['size_label'] ?? null;
                $is_2331_item = (string)($item['product_code'] ?? '') === '2331' || strpos((string)($item['product_name'] ?? ''), '2331') !== false;
                $items_payload[] = array(
                    'order_id'          => $order_id,
                    'product_id'        => !empty($item['product_id']) ? intval($item['product_id']) : null,
                    'requestion_item_id' => !empty($item['requestion_item_id']) ? intval($item['requestion_item_id']) : null,
                    'spec_id'           => !empty($item['spec_id']) ? intval($item['spec_id']) : null,
                    'size_id'           => !empty($item['size_id']) ? intval($item['size_id']) : null,
                    'color_id'          => !empty($item['color_id']) ? intval($item['color_id']) : null,
                    'product_name'      => sanitize_text_field($item['product_name']),
                    'spec_name'         => sanitize_text_field($item['spec_name'] ?? ''),
                    'size_label'        => sanitize_text_field($dim_text ?? ''),
                    'color_name'        => sanitize_text_field($item['color_name'] ?? ''),
                    'quantity'          => intval($item['quantity'] ?? 1),
                    'salesperson_note'  => sanitize_textarea_field($item['notes'] ?? ($item['salesperson_note'] ?? '')),
                    'item_cost_price'   => $is_2331_item ? null : $this->preserve_nullable_price($item['item_cost_price'] ?? 0),
                    'item_sale_price'   => $this->preserve_nullable_price($item['item_sale_price'] ?? null),
                    'discount_type'     => !empty($item['discount_type']) ? sanitize_text_field($item['discount_type']) : null,
                    'discount_value'    => isset($item['discount_value']) && $item['discount_value'] !== '' ? floatval($item['discount_value']) : null,
                    'discount_amount'   => floatval($item['discount_amount'] ?? 0),
                    'final_item_price'  => isset($item['final_item_price']) && $item['final_item_price'] !== '' ? floatval($item['final_item_price']) : null,
                    'max_discount_type' => !empty($item['max_discount_type']) ? sanitize_text_field($item['max_discount_type']) : null,
                    'max_discount_value'=> isset($item['max_discount_value']) && $item['max_discount_value'] !== '' ? floatval($item['max_discount_value']) : null,
                    'is_customized'     => $is_cust,
                    'custom_dimensions' => $item['custom_dimensions'] ?? ($is_cust ? $dim_text : null),
                    'technical_drawing_url' => !empty($item['technical_drawing_url']) ? esc_url_raw($item['technical_drawing_url']) : null
                );
            }

            if (!empty($items_payload)) {
                $items_res = $this->request_nas('make_order_items', 'POST', $items_payload);
                if (is_wp_error($items_res)) {
                    $this->rollback_created_order_on_nas($order_id);
                    return new WP_Error('nas_order_items_failed', 'Order creation rolled back because items could not be saved: ' . $items_res->get_error_message());
                }
            }
        }

        if (!empty($payload['money_received']) && floatval($payload['money_received']) > 0) {
            $pay_row = array(
                'order_id'       => $order_id,
                'amount'         => floatval($payload['money_received']),
                'payment_method' => 'CASH',
                'reference'      => $payload['reference_bill_no'] ?? 'INITIAL_PAYMENT',
                'notes'          => 'Initial payment recorded at order placement',
                'received_by'    => sanitize_text_field($payload['salesperson_name'] ?? 'Portal')
            );
            $pay_res = $this->request_nas('make_order_payments', 'POST', $pay_row);
            if (is_wp_error($pay_res)) {
                $this->rollback_created_order_on_nas($order_id);
                return new WP_Error('nas_initial_payment_failed', 'Order creation rolled back because initial payment failed: ' . $pay_res->get_error_message());
            }
        }

        $this->request_nas('make_order_updates', 'POST', array(
            'order_id'   => $order_id,
            'status'     => $payload['status'] ?? 'Placed',
            'stage'      => $payload['current_stage'] ?? 'Work in process',
            'note'       => 'Order created from Sales Portal',
            'updated_by' => sanitize_text_field($payload['salesperson_name'] ?? 'Portal')
        ));

        return array(
            'success'      => true,
            'id'           => $order_id,
            'order_number' => $payload['order_number'],
            'deduplicated' => false
        );
    }

    /**
     * Replays durable failed/queued orders to TrueNAS idempotently when NAS returns online.
     */
    public function sync_durable_failed_orders_to_nas() {
        $queue = get_option('le_make_durable_failed_orders', array());
        if (empty($queue) || !is_array($queue)) {
            return 0;
        }
        $recovered = 0;
        $remaining = array();
        foreach ($queue as $entry) {
            if (!is_array($entry) || empty($entry['payload'])) {
                continue;
            }
            $payload = $entry['payload'];
            $items = is_array($entry['items'] ?? null) ? $entry['items'] : array();
            $res = $this->create_order_on_nas($payload, $items);
            if (!is_wp_error($res) && !empty($res['success'])) {
                $recovered++;
            } else {
                $remaining[] = $entry;
            }
        }
        update_option('le_make_durable_failed_orders', $remaining);
        return $recovered;
    }

    /**
     * Replays durable pending orders from TrueNAS buffer to Supabase Cloud
     */
    public function process_pending_supabase_orders() {
        $queue = get_option('le_make_pending_orders_to_supabase', array());
        if (empty($queue) || !is_array($queue)) {
            return array('processed' => 0, 'remaining' => 0);
        }

        $processed = 0;
        $remaining = array();

        foreach ($queue as $item) {
            $payload = $item['payload'] ?? array();
            $items = $item['items'] ?? array();
            $order_number = $payload['order_number'] ?? '';

            if (empty($order_number)) {
                continue;
            }

            // Check idempotency: does order already exist in Supabase?
            $check = $this->request_supabase('make_orders?order_number=eq.' . urlencode($order_number) . '&select=id&limit=1', 'GET');
            if (!is_wp_error($check) && !empty($check)) {
                $processed++;
                continue;
            }

            $res = $this->create_order_on_supabase($payload, $items, false);
            if (!is_wp_error($res) && !empty($res['success'])) {
                $processed++;
            } else {
                $remaining[] = $item;
            }
        }

        update_option('le_make_pending_orders_to_supabase', $remaining);
        return array('processed' => $processed, 'remaining' => count($remaining));
    }

    /**
     * Stores order directly to Supabase Cloud with full columns + items when NAS is offline
     */
    private function create_order_on_supabase($payload, $items, $queue_for_nas = true) {
        $custom_details = array(
            'order_number'            => $payload['order_number'],
            'reference_bill_no'       => $payload['reference_bill_no'] ?? null,
            'target_delivery_days'    => $payload['target_delivery_days'] ?? null,
            'customer_name'           => $payload['customer_name'],
            'customer_phone'          => $payload['customer_phone'],
            'customer_email'          => $payload['customer_email'],
            'shipping_address'        => $payload['shipping_address'],
            'delivery_address'        => $payload['delivery_address'],
            'location_landmark'       => $payload['location_landmark'],
            'receiver_name'           => $payload['receiver_name'],
            'receiver_phone'          => $payload['receiver_phone'],
            'special_instructions'    => $payload['special_instructions'],
            'cost_price'              => $payload['cost_price'],
            'sale_price'              => $payload['sale_price'],
            'target_delivery_date'    => $payload['target_delivery_date'],
            'requested_delivery_date' => $payload['requested_delivery_date'],
            'salesman_id'             => $payload['salesman_id'] ?? null,
            'salesperson_name'        => $payload['salesperson_name'] ?? '',
            'items'                   => $items,
            'offline_created'         => true,
            'synced_to_nas'           => false
        );

        $supabase_payload = array(
            'order_number'            => $payload['order_number'],
            'furniture_name'          => $payload['furniture_name'],
            'description'             => $payload['description'],
            'quantity'                => $payload['quantity'],
            'designer_name'           => $payload['designer_name'],
            'status'                  => 'Placed',
            'priority'                => $payload['priority'],
            'delivery_date'           => $payload['target_delivery_date'],
            'target_delivery_date'    => $payload['target_delivery_date'],
            'requested_delivery_date' => $payload['requested_delivery_date'],
            'salesman_id'             => null, // Set null on Supabase to prevent user table FK mismatch
            'salesperson_name'        => $payload['salesperson_name'],
            'customer_id'             => $payload['customer_id'] ?? null,
            'customer_name'           => $payload['customer_name'],
            'customer_phone'          => $payload['customer_phone'],
            'customer_email'          => $payload['customer_email'],
            'shipping_address'        => $payload['shipping_address'],
            'delivery_address'        => $payload['delivery_address'],
            'location_landmark'       => $payload['location_landmark'],
            'receiver_name'           => $payload['receiver_name'],
            'receiver_phone'          => $payload['receiver_phone'],
            'special_instructions'    => $payload['special_instructions'],
            'cost_price'              => $payload['cost_price'],
            'sale_price'              => $payload['sale_price'],
            'custom_price'            => $payload['sale_price'] ?? $payload['cost_price'] ?? 0,
            'current_stage'           => 'Work in process',
            'invoice_attachment_urls' => $payload['invoice_attachment_urls'] ?? array(),
            'pdf_urls'                => $payload['pdf_urls'] ?? array(),
            'approval_status'         => 'awaiting_designer',
            'current_version'         => 1,
            'is_approved'             => true,
            'custom_details'          => $custom_details
        );

        $res = $this->request_supabase('make_orders', 'POST', $supabase_payload);
        if (is_wp_error($res)) {
            return $res;
        }

        $order_id = !empty($res[0]['id']) ? $res[0]['id'] : time();

        // Insert items into Supabase make_order_items table
        if (!empty($items) && is_array($items) && $order_id) {
            $sb_items = array();
            foreach ($items as $it) {
                $is_cust = !empty($it['is_customized']);
                $dim_text = $it['dimensions_text'] ?? $it['size_label'] ?? null;
                $sb_items[] = array(
                    'order_id'          => $order_id,
                    'product_id'        => !empty($it['product_id']) ? intval($it['product_id']) : null,
                    'requestion_item_id' => !empty($it['requestion_item_id']) ? intval($it['requestion_item_id']) : null,
                    'product_name'      => sanitize_text_field($it['product_name']),
                    'spec_name'         => sanitize_text_field($it['spec_name'] ?? ''),
                    'size_label'        => sanitize_text_field($dim_text ?? ''),
                    'color_name'        => sanitize_text_field($it['color_name'] ?? ''),
                    'quantity'          => intval($it['quantity'] ?? 1),
                    'salesperson_note'  => sanitize_textarea_field($it['notes'] ?? ''),
                    'item_cost_price'   => floatval($it['item_cost_price'] ?? 0),
                    'item_sale_price'   => !empty($it['item_sale_price']) ? floatval($it['item_sale_price']) : null,
                    'is_customized'     => $is_cust,
                    'custom_dimensions' => $it['custom_dimensions'] ?? ($is_cust ? $dim_text : null)
                );
            }
            if (!empty($sb_items)) {
                $this->request_supabase('make_order_items', 'POST', $sb_items);
            }
        }

        // Record initial payment into Supabase make_order_payments if received
        if ($order_id && !empty($payload['money_received']) && floatval($payload['money_received']) > 0) {
            $pay_row = array(
                'order_id'       => $order_id,
                'amount'         => floatval($payload['money_received']),
                'payment_method' => 'CASH',
                'reference'      => $payload['reference_bill_no'] ?? null,
                'notes'          => 'Initial payment recorded at order placement',
                'received_by'    => sanitize_text_field($payload['salesperson_name'] ?? 'Portal')
            );
            $this->request_supabase('make_order_payments', 'POST', $pay_row);
        }

        // Queue for NAS sync once NAS comes back online
        if ($queue_for_nas) {
            $queue = get_option('le_make_pending_orders_to_nas', array());
            $queue[] = array(
                'payload' => $payload,
                'items'   => $items,
                'created' => time()
            );
            update_option('le_make_pending_orders_to_nas', $queue);
        }

        return array(
            'success'      => true,
            'id'           => $order_id,
            'order_number' => $payload['order_number'],
            'data_source'  => 'supabase_backup',
            'nas_offline'  => true
        );
    }

    /**
     * Dual-write: Synchronously mirrors an order and its items to Supabase text storage
     */
    public function mirror_order_to_supabase_text($payload, $items) {
        $custom_details = array(
            'order_number'            => $payload['order_number'],
            'reference_bill_no'       => $payload['reference_bill_no'] ?? null,
            'target_delivery_days'    => $payload['target_delivery_days'] ?? null,
            'customer_name'           => $payload['customer_name'],
            'customer_phone'          => $payload['customer_phone'],
            'customer_email'          => $payload['customer_email'],
            'shipping_address'        => $payload['shipping_address'],
            'delivery_address'        => $payload['delivery_address'] ?? $payload['shipping_address'],
            'location_landmark'       => $payload['location_landmark'],
            'receiver_name'           => $payload['receiver_name'],
            'receiver_phone'          => $payload['receiver_phone'],
            'special_instructions'    => $payload['special_instructions'],
            'cost_price'              => $payload['cost_price'],
            'sale_price'              => $payload['sale_price'],
            'target_delivery_date'    => $payload['target_delivery_date'],
            'requested_delivery_date' => $payload['requested_delivery_date'],
            'salesman_id'             => $payload['salesman_id'] ?? null,
            'salesperson_name'        => $payload['salesperson_name'] ?? '',
            'items'                   => $items,
            'mirrored_from_nas'       => true
        );

        $supabase_payload = array(
            'order_number'            => $payload['order_number'],
            'furniture_name'          => $payload['furniture_name'],
            'description'             => $payload['description'],
            'quantity'                => $payload['quantity'],
            'designer_name'           => $payload['designer_name'],
            'status'                  => 'Placed',
            'priority'                => $payload['priority'],
            'delivery_date'           => $payload['target_delivery_date'],
            'target_delivery_date'    => $payload['target_delivery_date'],
            'requested_delivery_date' => $payload['requested_delivery_date'],
            'salesman_id'             => null,
            'salesperson_name'        => $payload['salesperson_name'],
            'customer_id'             => $payload['customer_id'] ?? null,
            'customer_name'           => $payload['customer_name'],
            'customer_phone'          => $payload['customer_phone'],
            'customer_email'          => $payload['customer_email'],
            'shipping_address'        => $payload['shipping_address'],
            'delivery_address'        => $payload['delivery_address'] ?? $payload['shipping_address'],
            'location_landmark'       => $payload['location_landmark'],
            'receiver_name'           => $payload['receiver_name'],
            'receiver_phone'          => $payload['receiver_phone'],
            'special_instructions'    => $payload['special_instructions'],
            'cost_price'              => $payload['cost_price'],
            'sale_price'              => $payload['sale_price'],
            'custom_price'            => $payload['sale_price'] ?? $payload['cost_price'] ?? 0,
            'current_stage'           => $payload['current_stage'] ?? 'Work in process',
            'invoice_attachment_urls' => $payload['invoice_attachment_urls'] ?? array(),
            'pdf_urls'                => $payload['pdf_urls'] ?? array(),
            'approval_status'         => 'awaiting_designer',
            'current_version'         => 1,
            'is_approved'             => true,
            'custom_details'          => $custom_details
        );

        $res = $this->request_supabase('make_orders', 'POST', $supabase_payload);
        if (is_wp_error($res) || empty($res[0]['id'])) {
            return false;
        }

        $order_id = $res[0]['id'];

        if (!empty($items) && is_array($items)) {
            $sb_items = array();
            foreach ($items as $it) {
                $is_cust = !empty($it['is_customized']);
                $dim_text = $it['dimensions_text'] ?? $it['size_label'] ?? null;
                $sb_items[] = array(
                    'order_id'          => $order_id,
                    'product_id'        => !empty($it['product_id']) ? intval($it['product_id']) : null,
                    'requestion_item_id' => !empty($it['requestion_item_id']) ? intval($it['requestion_item_id']) : null,
                    'product_name'      => sanitize_text_field($it['product_name']),
                    'spec_name'         => sanitize_text_field($it['spec_name'] ?? ''),
                    'size_label'        => sanitize_text_field($dim_text ?? ''),
                    'color_name'        => sanitize_text_field($it['color_name'] ?? ''),
                    'quantity'          => intval($it['quantity'] ?? 1),
                    'salesperson_note'  => sanitize_textarea_field($it['notes'] ?? ''),
                    'item_cost_price'   => floatval($it['item_cost_price'] ?? 0),
                    'item_sale_price'   => !empty($it['item_sale_price']) ? floatval($it['item_sale_price']) : null,
                    'is_customized'     => $is_cust,
                    'custom_dimensions' => $it['custom_dimensions'] ?? ($is_cust ? $dim_text : null)
                );
            }
            if (!empty($sb_items)) {
                $this->request_supabase('make_order_items', 'POST', $sb_items);
            }
        }

        return true;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // SUPABASE STORAGE MANAGER & 1GB ROLLING WINDOW PRUNER
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Uploads a file to Supabase Storage bucket 'make-portal-files'
     * Returns a server-authenticated object URL on success, or WP_Error on failure.
     */
    public function upload_file_to_supabase_storage($filename, $file_content, $mime_type = 'application/octet-stream') {
        $supabase_url = rtrim(get_option('le_make_supabase_url', self::DEFAULT_SUPABASE_URL), '/');
        $bucket = self::DEFAULT_SUPABASE_STORAGE_BUCKET;
        $clean_name = sanitize_file_name($filename);
        $url = $supabase_url . '/storage/v1/object/' . $bucket . '/' . $clean_name;

        $service_key = $this->get_service_key();
        if (empty($service_key)) {
            return new WP_Error('missing_supabase_key', 'Supabase storage credentials are not configured.');
        }
        $res = wp_remote_request($url, array(
            'method'    => 'POST',
            'timeout'   => 25,
            'headers'   => array(
                'Authorization' => 'Bearer ' . $service_key,
                'apikey'        => $service_key,
                'Content-Type'  => $mime_type,
                'x-upsert'      => 'true'
            ),
            'body'      => $file_content,
            'sslverify' => true
        ));

        if (is_wp_error($res)) {
            return $res;
        }

        $code = wp_remote_retrieve_response_code($res);
        if ($code >= 200 && $code < 300) {
            return $supabase_url . '/storage/v1/object/' . $bucket . '/' . $clean_name;
        }

        $body = wp_remote_retrieve_body($res);
        return new WP_Error('supabase_upload_failed', 'Failed to upload to Supabase Storage (' . $code . '): ' . $body);
    }

    /**
     * Calculates total bytes and file list currently in Supabase Storage
     */
    public function get_supabase_storage_usage() {
        $supabase_url = rtrim(get_option('le_make_supabase_url', self::DEFAULT_SUPABASE_URL), '/');
        $bucket = self::DEFAULT_SUPABASE_STORAGE_BUCKET;
        $url = $supabase_url . '/storage/v1/object/list/' . $bucket;

        $service_key = $this->get_service_key();
        $res = wp_remote_post($url, array(
            'timeout'   => 15,
            'headers'   => array(
                'Authorization' => 'Bearer ' . $service_key,
                'apikey'        => $service_key,
                'Content-Type'  => 'application/json'
            ),
            'body'      => json_encode(array(
                'prefix' => '',
                'limit'  => 1000,
                'sortBy' => array('column' => 'created_at', 'order' => 'asc') // Oldest first
            )),
            'sslverify' => true
        ));

        if (is_wp_error($res)) {
            return array('total_bytes' => 0, 'total_mb' => 0, 'count' => 0, 'objects' => array());
        }

        $objects = json_decode(wp_remote_retrieve_body($res), true);
        if (!is_array($objects)) {
            return array('total_bytes' => 0, 'total_mb' => 0, 'count' => 0, 'objects' => array());
        }

        $total_bytes = 0;
        foreach ($objects as $obj) {
            $total_bytes += intval($obj['metadata']['size'] ?? 0);
        }

        return array(
            'total_bytes' => $total_bytes,
            'total_mb'    => round($total_bytes / (1024 * 1024), 2),
            'count'       => count($objects),
            'objects'     => $objects
        );
    }

    /**
     * Prunes Supabase Storage to stay within 1 GB rolling window (oldest pruned first).
     * Permanent archive remains on TrueNAS.
     */
    public function prune_supabase_storage_to_1gb($target_max_bytes = self::MAX_SUPABASE_STORAGE_BYTES) {
        $usage = $this->get_supabase_storage_usage();
        if ($usage['total_bytes'] <= $target_max_bytes || empty($usage['objects'])) {
            return array('pruned_count' => 0, 'freed_bytes' => 0, 'current_mb' => $usage['total_mb']);
        }

        // Leave 10% headroom (down to ~920MB) to prevent constant thrashing
        $prune_target = intval($target_max_bytes * 0.9);
        $current_bytes = $usage['total_bytes'];
        $to_delete = array();
        $freed_bytes = 0;

        foreach ($usage['objects'] as $obj) {
            if ($current_bytes <= $prune_target) {
                break;
            }
            $file_size = intval($obj['metadata']['size'] ?? 0);
            $to_delete[] = $obj['name'];
            $current_bytes -= $file_size;
            $freed_bytes += $file_size;
        }

        if (!empty($to_delete)) {
            $supabase_url = rtrim(get_option('le_make_supabase_url', self::DEFAULT_SUPABASE_URL), '/');
            $bucket = self::DEFAULT_SUPABASE_STORAGE_BUCKET;
            $service_key = $this->get_service_key();

            wp_remote_request($supabase_url . '/storage/v1/object/' . $bucket, array(
                'method'    => 'DELETE',
                'timeout'   => 20,
                'headers'   => array(
                    'Authorization' => 'Bearer ' . $service_key,
                    'apikey'        => $service_key,
                    'Content-Type'  => 'application/json'
                ),
                'body'      => json_encode(array('prefixes' => $to_delete)),
                'sslverify' => true
            ));
        }

        return array(
            'pruned_count' => count($to_delete),
            'freed_bytes'  => $freed_bytes,
            'freed_mb'     => round($freed_bytes / (1024 * 1024), 2),
            'remaining_mb' => round($current_bytes / (1024 * 1024), 2)
        );
    }

    /**
     * Drains pending offline orders to NAS PostgreSQL when NAS reconnects
     */
    public function sync_pending_offline_orders_to_nas() {
        if (!$this->is_nas_online) {
            $this->resolve_active_endpoint(true);
        }
        if (!$this->is_nas_online) {
            return 0;
        }

        $queue = get_option('le_make_pending_orders_to_nas', array());
        if (empty($queue)) {
            return 0;
        }

        $synced_count = 0;
        $remaining = array();

        foreach ($queue as $item) {
            $order_res = $this->request_nas('make_orders', 'POST', $item['payload']);
            if (!is_wp_error($order_res) && !empty($order_res[0]['id'])) {
                $order_id = $order_res[0]['id'];
                if (!empty($item['items'])) {
                    $items_payload = array();
                    foreach ($item['items'] as $it) {
                        $is_cust = !empty($it['is_customized']);
                        $dim_text = $it['dimensions_text'] ?? $it['size_label'] ?? null;
                        $items_payload[] = array(
                            'order_id'          => $order_id,
                            'product_name'      => sanitize_text_field($it['product_name']),
                            'spec_name'         => sanitize_text_field($it['spec_name'] ?? ''),
                            'size_label'        => sanitize_text_field($dim_text ?? ''),
                            'color_name'        => sanitize_text_field($it['color_name'] ?? ''),
                            'quantity'          => intval($it['quantity'] ?? 1),
                            'salesperson_note'  => sanitize_textarea_field($it['notes'] ?? ''),
                            'item_cost_price'   => floatval($it['item_cost_price'] ?? 0),
                            'item_sale_price'   => !empty($it['item_sale_price']) ? floatval($it['item_sale_price']) : null,
                            'is_customized'     => $is_cust,
                            'custom_dimensions' => $it['custom_dimensions'] ?? ($is_cust ? $dim_text : null),
                            'technical_drawing_url' => !empty($it['technical_drawing_url']) ? esc_url_raw($it['technical_drawing_url']) : null
                        );
                    }
                    $this->request_nas('make_order_items', 'POST', $items_payload);
                }
                $synced_count++;
            } else {
                $remaining[] = $item;
            }
        }

        update_option('le_make_pending_orders_to_nas', $remaining);
        return $synced_count;
    }

    /**
     * Drains pending files to TrueNAS Storage when NAS reconnects.
     * Keeps copy in Supabase Storage (up to 1GB) so offline visitors retain context.
     */
    public function sync_pending_files_to_nas() {
        if (!$this->is_nas_online) {
            $this->resolve_active_endpoint(true);
        }
        if (!$this->is_nas_online) {
            return 0;
        }

        $files_queue = get_option('le_make_pending_file_transfers', array());
        if (empty($files_queue)) {
            return 0;
        }

        $nas_storage_url = get_option('le_make_nas_storage_url', self::DEFAULT_TUNNEL_STORAGE);
        $remaining = array();
        $transferred = 0;

        foreach ($files_queue as $file_entry) {
            $temp_path = $file_entry['local_path'] ?? '';
            $temp_url  = $file_entry['temp_url'] ?? $file_entry['supabase_url'] ?? '';
            $file_content = '';

            if ($temp_path && file_exists($temp_path)) {
                $stored_content = file_get_contents($temp_path);
                $file_content = $this->decrypt_private_staging_payload($stored_content);
                if (is_wp_error($file_content)) {
                    $remaining[] = $file_entry;
                    continue;
                }
            } elseif (!empty($temp_url)) {
                $download_url = $temp_url;
                $download_headers = array();
                $object_path = parse_url($temp_url, PHP_URL_PATH);
                $storage_prefix = '/storage/v1/object/';
                if (is_string($object_path) && strpos($object_path, $storage_prefix) !== false) {
                    $object_key = substr($object_path, strpos($object_path, $storage_prefix) + strlen($storage_prefix));
                    $object_key = preg_replace('#^public/#', '', $object_key);
                    $download_url = rtrim(get_option('le_make_supabase_url', self::DEFAULT_SUPABASE_URL), '/') . '/storage/v1/object/' . $object_key;
                    $service_key = $this->get_service_key();
                    if (empty($service_key)) {
                        $remaining[] = $file_entry;
                        continue;
                    }
                    $download_headers = array('Authorization' => 'Bearer ' . $service_key, 'apikey' => $service_key);
                }
                $res = wp_remote_get($download_url, array('timeout' => 25, 'headers' => $download_headers, 'sslverify' => true));
                if (!is_wp_error($res) && wp_remote_retrieve_response_code($res) === 200) {
                    $file_content = wp_remote_retrieve_body($res);
                }
            }

            if ($file_content) {
                $unique_name = basename($file_entry['filename']);
                $boundary = wp_generate_password(24, false);

                $body = "--{$boundary}\r\n";
                $body .= "Content-Disposition: form-data; name=\"file\"; filename=\"" . $unique_name . "\"\r\n";
                $body .= "Content-Type: " . ($file_entry['mime_type'] ?? 'application/octet-stream') . "\r\n\r\n";
                $body .= $file_content . "\r\n";
                $body .= "--{$boundary}--\r\n";

                // Upload to NAS Storage (https://storage.lenas.me)
                $upload_res = wp_remote_post(rtrim($nas_storage_url, '/') . '/upload', array(
                    'method'    => 'POST',
                    'timeout'   => 30,
                    'headers'   => array(
                        'Content-Type'             => 'multipart/form-data; boundary=' . $boundary,
                        'Authorization'           => 'Bearer ' . $this->get_nas_token(),
                        'X-Subfolder'              => 'make-order-files',
                        'CF-Access-Client-Id'     => $this->get_cf_id(),
                        'CF-Access-Client-Secret' => $this->get_cf_secret()
                    ),
                    'body'      => $body,
                    'sslverify' => true
                ));

                $code = is_wp_error($upload_res) ? 0 : wp_remote_retrieve_response_code($upload_res);
                if ($code >= 200 && $code < 300) {
                    $nas_file_url = rtrim($nas_storage_url, '/') . '/files/make-order-files/' . rawurlencode($unique_name);
                    if (!empty($file_entry['order_id'])) {
                        $this->request_nas('make_orders?id=eq.' . intval($file_entry['order_id']), 'PATCH', array(
                            'attachment_url' => $nas_file_url
                        ));
                    }

                    // Clean up local temp file if present
                    if ($temp_path && file_exists($temp_path)) {
                        @unlink($temp_path);
                    }

                    $transferred++;
                    continue;
                }
            }
            $remaining[] = $file_entry;
        }

        update_option('le_make_pending_file_transfers', $remaining);
        return $transferred;
    }

    /**
     * Backfills historical orders, items, and catalog products from TrueNAS into Supabase
     * when TrueNAS reconnects, so Supabase always holds a complete replica of text data.
     */
    public function backfill_nas_to_supabase() {
        if (!$this->is_nas_online) {
            $this->resolve_active_endpoint(true);
        }
        if (!$this->is_nas_online) {
            return 0;
        }

        // 1. Fetch recent orders from TrueNAS
        $nas_orders = $this->request_nas('make_orders?select=*,items:make_order_items(*),updates:make_order_updates(*)&order=id.asc&limit=150', 'GET');
        if (is_wp_error($nas_orders) || !is_array($nas_orders) || empty($nas_orders)) {
            return 0;
        }

        // 2. Query existing order numbers from Supabase
        $sb_existing = $this->request_supabase('make_orders?select=order_number', 'GET');
        $existing_numbers = array();
        if (is_array($sb_existing)) {
            foreach ($sb_existing as $row) {
                if (!empty($row['order_number'])) {
                    $existing_numbers[$row['order_number']] = true;
                }
            }
        }

        $backfilled = 0;
        foreach ($nas_orders as $o) {
            $o_num = $o['order_number'] ?? ('#' . $o['id']);
            if (!empty($existing_numbers[$o_num])) {
                continue; // Already in Supabase
            }

            // Mirror order to Supabase
            $items = $o['items'] ?? array();
            $this->mirror_order_to_supabase_text($o, $items);
            $backfilled++;
        }

        // 3. Backfill active catalog products from TrueNAS to Supabase
        $nas_products = $this->request_nas('make_products?is_active=eq.true&select=id,product_code,product_name,description,main_image,purchase_price,selling_price,is_active', 'GET');
        if (is_array($nas_products) && !empty($nas_products)) {
            $sb_products = $this->request_supabase('make_products?select=id,product_code', 'GET');
            $existing_codes = array();
            if (is_array($sb_products)) {
                foreach ($sb_products as $p) {
                    if (!empty($p['product_code'])) {
                        $existing_codes[$p['product_code']] = true;
                    }
                }
            }

            $missing_products = array();
            foreach ($nas_products as $np) {
                $code = $np['product_code'] ?? '';
                if ($code && empty($existing_codes[$code])) {
                    $missing_products[] = array(
                        'product_code'   => $code,
                        'product_name'   => $np['product_name'] ?? 'Product',
                        'description'    => $np['description'] ?? '',
                        'main_image'     => $np['main_image'] ?? '',
                        'purchase_price' => $np['purchase_price'] ?? 0,
                        'selling_price'  => $np['selling_price'] ?? 0,
                        'is_active'      => true
                    );
                }
            }

            if (!empty($missing_products)) {
                $this->request_supabase('make_products', 'POST', $missing_products);
            }
        }

        return $backfilled;
    }

    public function approve_order_version($order_id, $version_number, $approved_by, $comments = '', $is_admin = false, $expected_updated_at = null, $expected_version = null) {
        $order_id = intval($order_id);
        $existing_res = $this->request_nas(
            'make_orders?id=eq.' . $order_id . '&select=id,status,approval_status,current_version,updated_at,amount_due,production_hold,admin_approval_status,sale_price,cost_price&limit=1',
            'GET'
        );
        if (is_wp_error($existing_res)) return $existing_res;
        if (empty($existing_res[0])) return new WP_Error('not_found', 'Order not found.');
        $order = $existing_res[0];

        $status_norm = strtolower(trim((string) ($order['status'] ?? '')));
        $approval_norm = strtolower(trim((string) ($order['approval_status'] ?? '')));
        if ($status_norm === 'cancelled' || $status_norm === 'canceled' || $approval_norm === 'cancelled') {
            return new WP_Error('order_cancelled', 'Cannot approve a cancelled order.');
        }
        if ($approval_norm === 'pending_pricing_review') {
            return new WP_Error('pricing_review_required', 'This order is on Pricing Review Hold (Product 2331) and requires desktop administrative pricing-review override.');
        }
        $due_amount = floatval($order['amount_due'] ?? 0);
        $has_admin_release = (($order['admin_approval_status'] ?? '') === 'approved');
        if (($due_amount > 0 || !empty($order['production_hold'])) && !$is_admin && !$has_admin_release) {
            return new WP_Error(
                'production_hold',
                'Cannot approve order with outstanding balance (৳' . number_format($due_amount) . '). Request Administrator approval first.',
                array('amount_due' => $due_amount, 'production_hold' => true)
            );
        }
        if ($expected_version !== null && intval($order['current_version'] ?? 1) !== intval($expected_version)) {
            return new WP_Error('order_conflict', 'Conflict: Order version has changed since you loaded it. Refresh and retry.');
        }
        if (!empty($expected_updated_at) && !empty($order['updated_at']) && (string) $order['updated_at'] !== (string) $expected_updated_at) {
            return new WP_Error('order_conflict', 'Conflict: Order was modified by another user. Refresh and retry.');
        }

        $now = gmdate('c');
        $payload = array(
            'approval_status'  => 'sales_approved',
            'approved_version' => intval($version_number),
            'approved_by'      => sanitize_text_field($approved_by),
            'approved_at'      => $now,
            'status'           => 'Placed',
            'is_approved'      => true,
            'updated_at'       => $now
        );

        $filter = 'make_orders?id=eq.' . $order_id;
        if (!empty($expected_updated_at)) {
            $filter .= '&updated_at=eq.' . rawurlencode((string) $expected_updated_at);
        }
        $res = $this->request_nas($filter, 'PATCH', $payload);
        if (is_wp_error($res)) {
            return $res;
        }
        if (!empty($expected_updated_at) && (empty($res) || !is_array($res))) {
            return new WP_Error('order_conflict', 'Conflict: Order was modified concurrently during approval. Refresh and retry.');
        }

        $update_row = array(
            'order_id'   => $order_id,
            'status'     => 'Placed',
            'note'       => 'Version v' . intval($version_number) . ' approved by ' . sanitize_text_field($approved_by) . '. ' . sanitize_textarea_field($comments),
            'updated_by' => sanitize_text_field($approved_by)
        );
        $this->request_nas('make_order_updates', 'POST', $update_row);
        $this->request_nas('make_order_approvals', 'POST', array(
            'order_id'        => $order_id,
            'version_number'  => intval($version_number),
            'action'          => 'approved',
            'acted_by'        => sanitize_text_field($approved_by),
            'user_role'       => $is_admin ? 'admin' : 'salesperson',
            'notes_or_reason' => sanitize_textarea_field($comments ?: 'Approved via Sales Portal')
        ));

        return array('success' => true, 'version' => intval($version_number), 'updated_at' => $now);
    }

    public function reject_order_version($order_id, $version_number, $rejected_by, $reason = '', $expected_updated_at = null, $expected_version = null) {
        $order_id = intval($order_id);
        $existing_res = $this->request_nas('make_orders?id=eq.' . $order_id . '&select=id,status,approval_status,current_version,updated_at&limit=1', 'GET');
        if (is_wp_error($existing_res)) return $existing_res;
        if (empty($existing_res[0])) return new WP_Error('not_found', 'Order not found.');
        $order = $existing_res[0];

        if (strtolower(trim((string) ($order['status'] ?? ''))) === 'cancelled' || strtolower(trim((string) ($order['approval_status'] ?? ''))) === 'cancelled') {
            return new WP_Error('order_cancelled', 'Cannot reject a cancelled order.');
        }
        if ($expected_version !== null && intval($order['current_version'] ?? 1) !== intval($expected_version)) {
            return new WP_Error('order_conflict', 'Conflict: Order version changed since you loaded it. Refresh and retry.');
        }
        if (!empty($expected_updated_at) && !empty($order['updated_at']) && (string) $order['updated_at'] !== (string) $expected_updated_at) {
            return new WP_Error('order_conflict', 'Conflict: Order was modified by another user. Refresh and retry.');
        }

        $now = gmdate('c');
        $payload = array(
            'approval_status'  => 'rejected',
            'rejection_reason' => sanitize_textarea_field($reason),
            'status'           => 'Awaiting Pricing',
            'updated_at'       => $now
        );

        $filter = 'make_orders?id=eq.' . $order_id;
        if (!empty($expected_updated_at)) {
            $filter .= '&updated_at=eq.' . rawurlencode((string) $expected_updated_at);
        }
        $res = $this->request_nas($filter, 'PATCH', $payload);
        if (is_wp_error($res)) {
            return $res;
        }
        if (!empty($expected_updated_at) && (empty($res) || !is_array($res))) {
            return new WP_Error('order_conflict', 'Conflict: Order was modified concurrently. Refresh and retry.');
        }

        $update_row = array(
            'order_id'   => $order_id,
            'status'     => 'Revision Requested',
            'note'       => 'Version v' . intval($version_number) . ' rejected by ' . sanitize_text_field($rejected_by) . '. Reason: ' . sanitize_textarea_field($reason),
            'updated_by' => sanitize_text_field($rejected_by)
        );
        $this->request_nas('make_order_updates', 'POST', $update_row);

        return array('success' => true, 'updated_at' => $now);
    }

    /**
     * Safely cancels a MAKE order on TrueNAS without deleting records or corrupting financials.
     */
    public function cancel_order($order_id, $reason, $actor_name, $actor_role, $is_admin = false, $expected_updated_at = null, $expected_version = null) {
        $order_id = intval($order_id);
        $clean_reason = trim(sanitize_textarea_field($reason));
        if (strlen($clean_reason) < 3) {
            return new WP_Error('invalid_reason', 'A cancellation reason (at least 3 characters) is required.');
        }

        $existing_res = $this->request_nas('make_orders?id=eq.' . $order_id . '&select=*&limit=1', 'GET');
        if (is_wp_error($existing_res)) return $existing_res;
        if (empty($existing_res[0])) return new WP_Error('not_found', 'Order not found.');
        $order = $existing_res[0];

        $status_norm = strtolower(trim((string) ($order['status'] ?? '')));
        $approval_norm = strtolower(trim((string) ($order['approval_status'] ?? '')));
        if ($status_norm === 'cancelled' || $status_norm === 'canceled' || $approval_norm === 'cancelled') {
            return new WP_Error('already_cancelled', 'Order is already cancelled.');
        }
        if ($status_norm === 'delivered' || $status_norm === 'completed') {
            return new WP_Error('delivered_terminal', 'Delivered orders cannot be cancelled.');
        }

        $post_prod = array('production on going', 'in production', 'primary qc', 'color ongoing', 'color ongoing (oven)', 'qc final', 'packaging', 'ready to ship', 'delivered', 'welding', 'painting', 'ready for dispatch');
        if (in_array($status_norm, $post_prod, true) && !$is_admin) {
            return new WP_Error('forbidden_stage', 'Only Administrators can cancel orders after production has started.');
        }
        $has_posted_bill = !empty($order['bill_id']);
        if (!$has_posted_bill && !empty($order['reference_bill_no'])) {
            $bill_check = $this->request_nas('bills?invoice_number=eq.' . rawurlencode(trim((string) $order['reference_bill_no'])) . '&select=id&limit=1', 'GET');
            if (!is_wp_error($bill_check) && !empty($bill_check[0]['id'])) {
                $has_posted_bill = true;
            }
        }
        if (!$is_admin && (floatval($order['money_received'] ?? 0) > 0 || $has_posted_bill)) {
            return new WP_Error('financial_admin_required', 'Orders with recorded payments or linked bills require Administrator authorization to cancel.');
        }
        if ($expected_version !== null && intval($order['current_version'] ?? 1) !== intval($expected_version)) {
            return new WP_Error('order_conflict', 'Conflict: Order version changed since you loaded it. Refresh and retry.');
        }
        if (!empty($expected_updated_at) && !empty($order['updated_at']) && (string) $order['updated_at'] !== (string) $expected_updated_at) {
            return new WP_Error('order_conflict', 'Conflict: Order was modified by another user. Refresh and retry.');
        }

        $now = gmdate('c');
        $custom_details = is_array($order['custom_details'] ?? null) ? $order['custom_details'] : array();
        $custom_details['cancellation'] = array(
            'actor_name'      => sanitize_text_field($actor_name),
            'actor_role'      => sanitize_text_field($actor_role),
            'timestamp'       => $now,
            'reason'          => $clean_reason,
            'previous_status' => $order['status'] ?? null,
            'source'          => 'wordpress_portal'
        );

        $patch = array(
            'status'           => 'Cancelled',
            'current_stage'    => 'Cancelled',
            'approval_status'  => 'cancelled',
            'is_approved'      => false,
            'production_hold'  => false,
            'rejection_reason' => $clean_reason,
            'custom_details'   => $custom_details,
            'updated_at'       => $now
        );
        $filter = 'make_orders?id=eq.' . $order_id;
        if (!empty($expected_updated_at)) {
            $filter .= '&updated_at=eq.' . rawurlencode((string) $expected_updated_at);
        }
        $res = $this->request_nas($filter, 'PATCH', $patch);
        if (is_wp_error($res)) return $res;
        if (!empty($expected_updated_at) && (empty($res) || !is_array($res))) {
            return new WP_Error('order_conflict', 'Conflict: Order was modified concurrently while cancelling. Refresh and retry.');
        }

        $this->request_nas('make_order_alteration_log', 'POST', array(
            'order_id'    => $order_id,
            'altered_by'  => sanitize_text_field($actor_name),
            'user_role'   => sanitize_text_field($actor_role),
            'field_name'  => 'status',
            'old_value'   => (string) ($order['status'] ?? ''),
            'new_value'   => 'Cancelled',
            'reason'      => $clean_reason,
            'altered_at'  => $now
        ));
        $this->request_nas('make_order_updates', 'POST', array(
            'order_id'   => $order_id,
            'status'     => 'Cancelled',
            'stage'      => 'Cancelled',
            'note'       => 'Order cancelled via Sales Portal by ' . sanitize_text_field($actor_name) . ' (' . sanitize_text_field($actor_role) . '). Reason: ' . $clean_reason,
            'updated_by' => sanitize_text_field($actor_name) . ' (' . sanitize_text_field($actor_role) . ')'
        ));

        return array(
            'success'    => true,
            'status'     => 'Cancelled',
            'updated_at' => $now
        );
    }

    public function get_version_diff($order_id, $v_from, $v_to) {
        $res = $this->request('make_order_versions?order_id=eq.' . intval($order_id) . '&version_number=in.(' . intval($v_from) . ',' . intval($v_to) . ')&order=version_number.asc', 'GET');
        if (is_wp_error($res)) {
            return $res;
        }

        $v_from_data = null;
        $v_to_data = null;

        foreach ($res as $v) {
            if ($v['version_number'] == $v_from) $v_from_data = $v;
            if ($v['version_number'] == $v_to) $v_to_data = $v;
        }

        $field_changes = array();
        if ($v_from_data && $v_to_data) {
            $from_snap = is_string($v_from_data['order_data']) ? json_decode($v_from_data['order_data'], true) : $v_from_data['order_data'];
            $to_snap = is_string($v_to_data['order_data']) ? json_decode($v_to_data['order_data'], true) : $v_to_data['order_data'];

            $keys = array('furniture_name', 'quantity', 'sale_price', 'priority', 'delivery_date', 'target_delivery_date', 'description');
            foreach ($keys as $k) {
                if (isset($from_snap[$k]) && isset($to_snap[$k]) && $from_snap[$k] !== $to_snap[$k]) {
                    $field_changes[] = array('field' => $k, 'old_value' => $from_snap[$k], 'new_value' => $to_snap[$k]);
                }
            }
        }

        return $this->sanitize_for_role(array(
            'version_from' => $v_from,
            'version_to'   => $v_to,
            'fieldChanges' => $field_changes,
            'v_from_data'  => $v_from_data,
            'v_to_data'    => $v_to_data
        ));
    }

    public function get_order_versions($order_id) {
        $res = $this->request('make_order_versions?order_id=eq.' . intval($order_id) . '&order=version_number.desc', 'GET');
        if (is_wp_error($res)) {
            return $res;
        }
        return $this->sanitize_for_role($res);
    }

    /**
     * Look up a user profile in TrueNAS PostgreSQL users table by username or email.
     * STRICTLY excludes password_hash and auth_id (least-privilege PostgREST column allowlist).
     */
    public function get_user_by_login($login) {
        $login_clean = trim((string) $login);
        if ($login_clean === '') {
            return null;
        }

        $select = 'id,username,full_name,role,is_active,group_id,email,phone,user_groups(id,name,description,permissions,is_active)';
        $endpoint = 'users?or=(username.eq.' . rawurlencode($login_clean) . ',email.eq.' . rawurlencode($login_clean) . ')&select=' . $select . '&limit=1';
        $res = $this->request_nas($endpoint, 'GET');
        if (is_wp_error($res) || empty($res) || !is_array($res)) {
            return null;
        }

        return $res[0];
    }

    /**
     * Authoritatively authenticate a staff user inside TrueNAS PostgreSQL via
     * public.portal_authenticate_staff(p_login, p_password, p_client_ip, p_gateway_ip).
     *
     * Security guarantees:
     *  - Password hashes never leave PostgreSQL.
     *  - Fails closed (WP_Error) when TrueNAS is unreachable or the service JWT is invalid/expired.
     *  - Never silently falls back to Supabase or legacy WordPress password hashes.
     *  - Returns null when credentials are invalid or the account is inactive.
     */
    public function authenticate_user_by_login($login, $password, $client_ip = null, $gateway_ip = null) {
        $login_clean = trim((string) $login);
        $password_raw = (string) $password;
        if ($login_clean === '' || $password_raw === '') {
            return null;
        }

        $resolved_client_ip = $client_ip !== null && trim((string) $client_ip) !== ''
            ? sanitize_text_field((string) $client_ip)
            : sanitize_text_field((string) ($_SERVER['REMOTE_ADDR'] ?? 'unknown'));
        $resolved_gateway_ip = $gateway_ip !== null && trim((string) $gateway_ip) !== ''
            ? sanitize_text_field((string) $gateway_ip)
            : sanitize_text_field((string) ($_SERVER['REMOTE_ADDR'] ?? 'unknown'));

        $res = $this->request_nas('rpc/portal_authenticate_staff', 'POST', array(
            'p_login'      => $login_clean,
            'p_password'   => $password_raw,
            'p_client_ip'  => $resolved_client_ip,
            'p_gateway_ip' => $resolved_gateway_ip,
        ));

        if (is_wp_error($res)) {
            return new WP_Error(
                'nas_auth_unavailable',
                'TrueNAS staff authentication boundary is unavailable: ' . $res->get_error_message(),
                array('upstream_code' => $res->get_error_code())
            );
        }

        if (is_array($res) && !empty($res[0]) && is_array($res[0])) {
            // Strip any unexpected sensitive column defensively
            unset($res[0]['password_hash'], $res[0]['auth_id']);
            return $res[0];
        }

        return null;
    }

    /**
     * Validate an LE-SOFT operator session token server-side via TrueNAS RPC
     * public.erp_validate_operator_session(p_session_token).
     */
    public function validate_operator_session($session_token) {
        $token = trim((string) $session_token);
        if ($token === '') {
            return new WP_Error('missing_operator_session', 'Operator session token is required.');
        }
        $res = $this->request_nas('rpc/erp_validate_operator_session', 'POST', array(
            'p_session_token' => $token,
        ));
        if (is_wp_error($res)) {
            return $res;
        }
        if (!is_array($res) || empty($res['valid']) || empty($res['user'])) {
            return new WP_Error('invalid_operator_session', $res['message'] ?? 'Operator session is invalid or expired.');
        }
        return $res;
    }

    /**
     * Query a single staff user profile by ID from TrueNAS (never requesting password_hash).
     */
    public function get_user_by_id($id) {
        $id = intval($id);
        if ($id <= 0) {
            return null;
        }

        $select = 'id,username,full_name,role,is_active,group_id,email,phone,user_groups(id,name,description,permissions,is_active)';
        $endpoint = 'users?id=eq.' . $id . '&select=' . $select . '&limit=1';
        $res = $this->request_nas($endpoint, 'GET');
        if (is_wp_error($res) || empty($res) || !is_array($res)) {
            return null;
        }

        return $res[0];
    }

    /**
     * Query all active staff profiles from TrueNAS (never requesting password_hash).
     */
    public function get_all_staff_users() {
        $select = 'id,username,full_name,role,is_active,group_id,email,phone,user_groups(id,name,description,permissions,is_active)';
        $endpoint = 'users?select=' . $select . '&is_active=eq.1&order=id.asc';
        $res = $this->request_nas($endpoint, 'GET');
        if (is_wp_error($res) || empty($res) || !is_array($res)) {
            return array();
        }
        return $res;
    }

    /**
     * Dispatch notification to TrueNAS notifications table
     */
    public function create_nas_notification($title, $message, $recipient_ids = array(), $metadata = array(), $sender_id = null) {
        $base_row = array(
            'title'        => sanitize_text_field($title),
            'message'      => sanitize_textarea_field($message),
            'sender_id'    => $sender_id ? intval($sender_id) : null,
            'action_path'  => isset($metadata['action_path']) ? $metadata['action_path'] : '/make/track',
            'action_label' => isset($metadata['action_label']) ? $metadata['action_label'] : 'View Order',
            'metadata'     => $metadata,
            'is_read'      => false,
            'created_at'   => current_time('mysql', 1)
        );

        if (empty($recipient_ids)) {
            $base_row['recipient_id'] = null;
            return $this->request('notifications', 'POST', $base_row);
        }

        $rows = array();
        foreach ($recipient_ids as $rid) {
            $row = $base_row;
            $row['recipient_id'] = intval($rid);
            $rows[] = $row;
        }

        return $this->request('notifications', 'POST', $rows);
    }

    /**
     * Fetch unread & recent notifications for a user
     */
    public function get_user_notifications($user_id = null, $limit = 30) {
        $filter = $user_id ? 'or=(recipient_id.eq.' . intval($user_id) . ',recipient_id.is.null)' : 'recipient_id.is.null';
        $endpoint = 'notifications?' . $filter . '&order=created_at.desc&limit=' . intval($limit);
        $res = $this->request($endpoint, 'GET');
        if (is_wp_error($res) || !is_array($res)) {
            return array();
        }
        return $res;
    }

    /**
     * Mark single notification read (scoped to recipient_id or broadcast when recipient_id provided)
     */
    public function mark_notification_read($id, $recipient_id = null) {
        $filter = 'id=eq.' . intval($id);
        if ($recipient_id !== null && intval($recipient_id) > 0) {
            $filter .= '&or=(recipient_id.eq.' . intval($recipient_id) . ',recipient_id.is.null)';
        } else {
            $filter .= '&recipient_id=is.null';
        }
        return $this->request('notifications?' . $filter, 'PATCH', array('is_read' => true));
    }

    /**
     * Mark all notifications read for a user
     */
    public function mark_all_notifications_read($user_id = null) {
        $filter = $user_id ? 'or=(recipient_id.eq.' . intval($user_id) . ',recipient_id.is.null)&is_read=eq.false' : 'recipient_id.is.null&is_read=eq.false';
        return $this->request('notifications?' . $filter, 'PATCH', array('is_read' => true));
    }

    /**
     * Record a production stage update with optional progress photo & notify stakeholders
     */
    public function update_order_stage($order_id, $stage, $note, $photo_url, $updated_by, $user_role = 'factory_manager', $expected_updated_at = null, $expected_version = null) {
        $order_id = intval($order_id);
        $clean_stage = sanitize_text_field($stage);
        $clean_note = sanitize_textarea_field($note);
        $clean_by = sanitize_text_field($updated_by);

        // 1. Fetch current order to verify terminal state, production hold, and concurrency
        $order_res = $this->request_nas('make_orders?id=eq.' . $order_id . '&select=id,status,approval_status,current_version,updated_at,furniture_name,salesman_id,salesperson_name,designer_name,production_hold,admin_approval_status,amount_due', 'GET');
        if (is_wp_error($order_res)) {
            return $order_res;
        }
        if (empty($order_res[0])) {
            return new WP_Error('not_found', 'Order not found.');
        }
        $order = $order_res[0];

        $status_norm = strtolower(trim((string) ($order['status'] ?? '')));
        if ($status_norm === 'cancelled' || $status_norm === 'canceled' || strtolower(trim((string) ($order['approval_status'] ?? ''))) === 'cancelled') {
            return new WP_Error('order_cancelled', 'Cannot advance production stage: Order has been cancelled.');
        }

        // Enforce Production Hold: If order is on hold and admin has not approved, reject transition
        if (!empty($order['production_hold']) && ($order['admin_approval_status'] ?? '') !== 'approved') {
            $due_msg = !empty($order['amount_due']) ? (' (Outstanding balance: ৳' . number_format(floatval($order['amount_due'])) . ')') : '';
            return new WP_Error('production_hold', 'Cannot advance production stage: Order is on Production Hold' . $due_msg . '. Administrator approval is required to proceed.');
        }

        if ($expected_version !== null && intval($order['current_version'] ?? 1) !== intval($expected_version)) {
            return new WP_Error('order_conflict', 'Conflict: Order version changed since you loaded it. Refresh and retry.');
        }
        if (!empty($expected_updated_at) && !empty($order['updated_at']) && (string) $order['updated_at'] !== (string) $expected_updated_at) {
            return new WP_Error('order_conflict', 'Conflict: Order was modified by another user. Refresh and retry.');
        }

        $now = gmdate('c');

        // 2. Update make_orders atomically first (with optimistic concurrency predicate if provided)
        $order_update = array(
            'status'        => $clean_stage,
            'current_stage' => $clean_stage,
            'updated_at'    => $now
        );
        if ($photo_url) {
            $order_update['current_stage_photo'] = $photo_url;
        }
        if ($user_role === 'factory_manager' || strpos(strtolower($user_role), 'factory') !== false) {
            $order_update['factory_manager_name'] = $clean_by;
        }
        $filter = 'make_orders?id=eq.' . $order_id;
        if (!empty($expected_updated_at)) {
            $filter .= '&updated_at=eq.' . rawurlencode((string) $expected_updated_at);
        }
        $upd_res = $this->request_nas($filter, 'PATCH', $order_update);
        if (is_wp_error($upd_res)) {
            return $upd_res;
        }
        if (!empty($expected_updated_at) && (empty($upd_res) || !is_array($upd_res))) {
            return new WP_Error('order_conflict', 'Conflict: Order was modified concurrently while advancing stage. Refresh and retry.');
        }

        // 3. Insert make_order_updates timeline record
        $update_payload = array(
            'order_id'   => $order_id,
            'status'     => $clean_stage,
            'stage'      => $clean_stage,
            'note'       => $clean_note,
            'photo_url'  => $photo_url ?: null,
            'photo_urls' => $photo_url ? array($photo_url) : array(),
            'updated_by' => $clean_by . ' (' . ucwords(str_replace('_', ' ', $user_role)) . ')'
        );
        $this->request_nas('make_order_updates', 'POST', $update_payload);

        // 4. Send Notifications to Salesman, Designer, and Admins
        $furniture_name = $order ? $order['furniture_name'] : ('Order #' . $order_id);
        $notif_title = 'Stage Update: ' . $furniture_name . ' → ' . $clean_stage;
        $notif_msg = $clean_by . ' updated order #' . $order_id . ' to "' . $clean_stage . '".' . ($clean_note ? (' Note: ' . $clean_note) : '') . ($photo_url ? ' [Photo Attached]' : '');

        $recipients = array();
        if (!empty($order['salesman_id'])) {
            $recipients[] = intval($order['salesman_id']);
        }

        $this->create_nas_notification(
            $notif_title,
            $notif_msg,
            $recipients,
            array(
                'order_id'   => $order_id,
                'stage'      => $clean_stage,
                'photo_url'  => $photo_url,
                'action_path' => '/make/track'
            )
        );

        return array(
            'success'    => true,
            'stage'      => $clean_stage,
            'photo_url'  => $photo_url,
            'updated_at' => $now
        );
    }

    /**
     * Request administrator approval to proceed with production despite an unpaid balance / hold
     */
    public function request_production_approval($order_id, $notes = '', $user = null) {
        $order_id = intval($order_id);
        if (!$user) {
            $user = wp_get_current_user();
        }
        $user_name = $user ? ($user->display_name ?: $user->user_login) : 'Staff';
        $now = current_time('mysql', 1);

        $order_res = $this->request('make_orders?id=eq.' . $order_id . '&select=id,order_number,furniture_name,amount_due', 'GET');
        if (is_wp_error($order_res) || empty($order_res)) {
            return new WP_Error('not_found', 'Order not found');
        }
        $order = $order_res[0];

        $payload = array(
            'admin_approval_status'       => 'pending',
            'admin_approval_requested_by' => $user_name,
            'admin_approval_requested_at' => $now,
            'admin_approval_notes'        => sanitize_textarea_field($notes),
            'updated_at'                  => $now
        );

        $this->request('make_orders?id=eq.' . $order_id, 'PATCH', $payload);
        if ($this->connection_tier === 'cloudflare_tunnel') {
            $this->request_supabase('make_orders?id=eq.' . $order_id, 'PATCH', $payload);
        }

        $note_text = 'Production release approval requested from Admin' . ($notes ? (': ' . sanitize_textarea_field($notes)) : '');
        $update_row = array(
            'order_id'   => $order_id,
            'status'     => 'Pending Admin Approval',
            'note'       => $note_text,
            'updated_by' => $user_name
        );
        $this->request('make_order_updates', 'POST', $update_row);
        if ($this->connection_tier === 'cloudflare_tunnel') {
            $this->request_supabase('make_order_updates', 'POST', $update_row);
        }

        return array('success' => true, 'message' => 'Production approval request submitted to Administrators.');
    }

    /**
     * Decide (approve or reject) production release on a held order (Admin only)
     */
    public function decide_production_approval($order_id, $decision, $notes = '', $user = null) {
        $order_id = intval($order_id);
        if (!$user) {
            $user = wp_get_current_user();
        }
        $user_name = $user ? ($user->display_name ?: $user->user_login) : 'Admin';
        $now = current_time('mysql', 1);
        $is_approved = ($decision === 'approved');

        $payload = array(
            'admin_approval_status'       => $decision,
            'admin_approval_decision_by'  => $user_name,
            'admin_approval_decision_at'  => $now,
            'admin_approval_notes'        => sanitize_textarea_field($notes),
            'production_hold'             => !$is_approved,
            'updated_at'                  => $now
        );

        $this->request('make_orders?id=eq.' . $order_id, 'PATCH', $payload);
        if ($this->connection_tier === 'cloudflare_tunnel') {
            $this->request_supabase('make_orders?id=eq.' . $order_id, 'PATCH', $payload);
        }

        $action_text = $is_approved ? 'APPROVED' : 'REJECTED';
        $note_text = 'Production release ' . $action_text . ' by ' . $user_name . ($notes ? (': ' . sanitize_textarea_field($notes)) : '');
        $update_row = array(
            'order_id'   => $order_id,
            'status'     => $is_approved ? 'Approved for Production' : 'Hold Confirmed',
            'note'       => $note_text,
            'updated_by' => $user_name
        );
        $this->request('make_order_updates', 'POST', $update_row);
        if ($this->connection_tier === 'cloudflare_tunnel') {
            $this->request_supabase('make_order_updates', 'POST', $update_row);
        }

        return array('success' => true, 'decision' => $decision, 'message' => 'Production approval ' . $decision . '.');
    }

    /**
     * Authoritatively record an order payment, update amount due, and evaluate production hold
     */
    public function record_order_payment($order_id, $amount, $payment_method = 'CASH', $reference = '', $notes = '', $user = null) {
        $order_id = intval($order_id);
        $amount = floatval($amount);
        if ($amount <= 0) {
            return new WP_Error('invalid_amount', 'Payment amount must be greater than zero');
        }

        if (!$user) {
            $user = wp_get_current_user();
        }
        $user_name = $user ? ($user->display_name ?: $user->user_login) : 'Staff';

        $order_res = $this->request('make_orders?id=eq.' . $order_id . '&select=id,order_number,furniture_name,final_price,sale_price,money_received,amount_due,payment_status,production_hold,admin_approval_status', 'GET');
        if (is_wp_error($order_res) || empty($order_res)) {
            return new WP_Error('not_found', 'Order not found');
        }
        $order = $order_res[0];

        $total_price = isset($order['final_price']) && $order['final_price'] !== null ? floatval($order['final_price']) : floatval($order['sale_price'] ?? 0);
        $current_received = floatval($order['money_received'] ?? 0);
        $new_received = round($current_received + $amount, 2);

        if ($total_price > 0 && $new_received > $total_price + 0.01) {
            return new WP_Error('overpayment', 'Payment exceeds total amount due');
        }

        $new_amount_due = max(0, round($total_price - $new_received, 2));
        $new_status = ($new_amount_due <= 0) ? 'paid' : ($new_received > 0 ? 'partial' : 'unpaid');
        $new_hold = ($new_amount_due > 0 && ($order['admin_approval_status'] ?? '') !== 'approved');
        $now = current_time('mysql', 1);

        // 1. Insert into make_order_payments
        $pay_row = array(
            'order_id'       => $order_id,
            'amount'         => $amount,
            'payment_method' => sanitize_text_field($payment_method ?: 'CASH'),
            'reference'      => sanitize_text_field($reference ?: null),
            'notes'          => sanitize_textarea_field($notes ?: null),
            'received_by'    => $user_name
        );
        $this->request('make_order_payments', 'POST', $pay_row);
        if ($this->connection_tier === 'cloudflare_tunnel') {
            $this->request_supabase('make_order_payments', 'POST', $pay_row);
        }

        // 2. Update order header
        $order_payload = array(
            'money_received'  => $new_received,
            'amount_due'      => $new_amount_due,
            'payment_status'  => $new_status,
            'production_hold' => $new_hold,
            'hold_reason'     => $new_hold ? ('Outstanding balance of ৳' . number_format($new_amount_due) . ' due') : null,
            'updated_at'      => $now
        );
        $this->request('make_orders?id=eq.' . $order_id, 'PATCH', $order_payload);
        if ($this->connection_tier === 'cloudflare_tunnel') {
            $this->request_supabase('make_orders?id=eq.' . $order_id, 'PATCH', $order_payload);
        }

        // 3. Timeline note
        $note_text = 'Payment of ৳' . number_format($amount) . ' received (' . ($payment_method ?: 'CASH') . '). Remaining balance: ৳' . number_format($new_amount_due) . ($new_hold ? ' [HOLD ACTIVE]' : ' [HOLD RELEASED]');
        $update_row = array(
            'order_id'   => $order_id,
            'status'     => $new_hold ? 'Production Hold' : ($order['status'] ?? 'Payment Received'),
            'note'       => $note_text,
            'updated_by' => $user_name
        );
        $this->request('make_order_updates', 'POST', $update_row);
        if ($this->connection_tier === 'cloudflare_tunnel') {
            $this->request_supabase('make_order_updates', 'POST', $update_row);
        }

        return array(
            'success'         => true,
            'money_received'  => $new_received,
            'amount_due'      => $new_amount_due,
            'payment_status'  => $new_status,
            'production_hold' => $new_hold
        );
    }

    /**
     * Retrieve payment ledger history for an order
     */
    public function get_order_payments($order_id) {
        $order_id = intval($order_id);
        $endpoint = 'make_order_payments?order_id=eq.' . $order_id . '&order=created_at.desc';
        $res = $this->request($endpoint, 'GET');
        if (is_wp_error($res) || !is_array($res)) {
            return array();
        }
        return $res;
    }

    /**
     * Attach a file, drawing or image to an existing order (Admin, Designer, Salesman)
     */
    public function attach_file_to_order($order_id, $file_url, $file_name, $note = '', $user = null) {
        if (!$user) {
            $user = wp_get_current_user();
        }
        $order_id = intval($order_id);
        $clean_url = esc_url_raw($file_url);
        $clean_name = sanitize_text_field($file_name);
        $clean_note = sanitize_textarea_field($note);
        $user_name = $user->display_name ?: $user->user_login;
        $user_roles = (array)$user->roles;
        $role_str = in_array('administrator', $user_roles, true) ? 'Admin' : (in_array('make_designer', $user_roles, true) ? 'Designer' : 'Salesperson');

        // 1. Fetch current order
        $order = null;
        $order_res = $this->request('make_orders?id=eq.' . $order_id . '&select=id,furniture_name,salesman_id,pdf_urls,invoice_attachment_urls', 'GET');
        if (!is_wp_error($order_res) && !empty($order_res)) {
            $order = $order_res[0];
        }

        // 2. Insert into make_order_updates
        $update_payload = array(
            'order_id'   => $order_id,
            'status'     => 'Attachment Added',
            'stage'      => 'Attachment',
            'note'       => $clean_note ?: ('Attached: ' . $clean_name),
            'photo_url'  => $clean_url,
            'photo_urls' => array($clean_url),
            'updated_by' => $user_name . ' (' . $role_str . ')'
        );
        $this->request('make_order_updates', 'POST', $update_payload);

        // 3. Update invoice_attachment_urls & pdf_urls on make_orders if applicable
        if ($order) {
            $existing_invoices = is_array($order['invoice_attachment_urls'] ?? null) ? $order['invoice_attachment_urls'] : array();
            $existing_pdfs = is_array($order['pdf_urls'] ?? null) ? $order['pdf_urls'] : array();
            $is_image = (bool)preg_match('/\.(jpg|jpeg|png|webp)$/i', $clean_url);

            $patch_order = array(
                'updated_at' => current_time('mysql', 1)
            );
            $needs_update = false;

            if ($is_image && !in_array($clean_url, $existing_invoices, true)) {
                $existing_invoices[] = $clean_url;
                $patch_order['invoice_attachment_urls'] = $existing_invoices;
                $needs_update = true;
            }

            if (!in_array($clean_url, $existing_pdfs, true)) {
                $existing_pdfs[] = $clean_url;
                $patch_order['pdf_urls'] = $existing_pdfs;
                $needs_update = true;
            }

            if ($needs_update) {
                $this->request('make_orders?id=eq.' . $order_id, 'PATCH', $patch_order);

                // Mirror to Supabase
                if ($this->connection_tier === 'cloudflare_tunnel') {
                    $this->request_supabase('make_orders?id=eq.' . $order_id, 'PATCH', $patch_order);
                }
            }
        }

        if ($this->connection_tier === 'cloudflare_tunnel') {
            $this->request_supabase('make_order_updates', 'POST', $update_payload);
        }

        // 4. Send notification
        $furniture_name = $order ? $order['furniture_name'] : ('Order #' . $order_id);
        $notif_title = 'New Attachment: ' . $furniture_name;
        $notif_msg = $user_name . ' attached ' . $clean_name . ' to order #' . $order_id . ($clean_note ? (' — ' . $clean_note) : '');
        $recipients = array();
        if (!empty($order['salesman_id'])) {
            $recipients[] = intval($order['salesman_id']);
        }
        $this->create_nas_notification($notif_title, $notif_msg, $recipients, array(
            'order_id'    => $order_id,
            'file_url'    => $clean_url,
            'action_path' => '/make/track'
        ));

        return array(
            'success'   => true,
            'file_url'  => $clean_url,
            'file_name' => $clean_name
        );
    }

    /**
     * Resolve appropriate WordPress role from TrueNAS/LESOFT user record
     */
    public function map_nas_role_to_wp($nas_user) {
        $nas_role = strtolower($nas_user['role'] ?? '');
        $group_name = '';
        $group_perms = array();

        if (!empty($nas_user['user_groups'])) {
            $group_name = $nas_user['user_groups']['name'] ?? '';
            $raw_perms = $nas_user['user_groups']['permissions'] ?? array();
            if (is_string($raw_perms)) {
                $group_perms = json_decode($raw_perms, true) ?: array();
            } elseif (is_array($raw_perms)) {
                $group_perms = $raw_perms;
            }
        }

        if ($nas_role === 'auditor' || $nas_role === 'make_auditor' || stripos($group_name, 'auditor') !== false) {
            return 'make_auditor';
        }
        if ($nas_role === 'superadmin' || $nas_role === 'admin' || stripos($group_name, 'admin') !== false) {
            return 'administrator';
        }
        if (in_array($nas_role, array('furniture_designer', 'furniture designer', 'designer', 'make_designer'), true) || stripos($group_name, 'designer') !== false || !empty($group_perms['set_make_cost_price']) || !empty($group_perms['set_make_sale_price'])) {
            return 'make_designer';
        }
        if (in_array($nas_role, array('factory_manager', 'factory manager', 'make_factory_manager', 'factory'), true) || stripos($group_name, 'factory') !== false || !empty($group_perms['update_production_status']) || !empty($group_perms['upload_production_photos'])) {
            return 'make_factory_manager';
        }
        return 'make_salesperson';
    }

    /**
     * Automatically publish a single user from the software database into WordPress website database
     *
     * @param array $nas_user User record from TrueNAS / Supabase users table
     * @param string|null $plain_password Optional plain-text password to set in WordPress
     * @return WP_User|WP_Error
     */
    public function publish_user_to_wp($nas_user, $plain_password = null) {
        if (empty($nas_user) || empty($nas_user['username'])) {
            return new WP_Error('invalid_nas_user', 'Invalid user record from software database');
        }

        $clean_username = sanitize_user($nas_user['username'], true);
        $nas_id = intval($nas_user['id'] ?? 0);
        $role_slug = $this->map_nas_role_to_wp($nas_user);

        // Find existing WP user by le_nas_user_id meta, login, or email
        $wp_user = null;
        if ($nas_id > 0) {
            $users_by_meta = get_users(array(
                'meta_key'   => 'le_nas_user_id',
                'meta_value' => $nas_id,
                'number'     => 1
            ));
            if (!empty($users_by_meta)) {
                $wp_user = $users_by_meta[0];
            }
        }

        if (!$wp_user) {
            $wp_user = get_user_by('login', $clean_username);
        }

        $email_to_use = sanitize_email($nas_user['email'] ?? '');
        if (!$wp_user && !empty($email_to_use) && is_email($email_to_use)) {
            $wp_user = get_user_by('email', $email_to_use);
        }

        // If email is missing or already taken by another user, generate a valid unique local email
        if (empty($email_to_use) || !is_email($email_to_use)) {
            $email_to_use = $clean_username . '@leadingedge.com.bd';
        }

        $display_name = !empty($nas_user['full_name']) ? sanitize_text_field($nas_user['full_name']) : $clean_username;

        if ($wp_user) {
            // Update existing WordPress user
            $update_data = array(
                'ID'           => $wp_user->ID,
                'display_name' => $display_name,
            );
            if (!empty($plain_password)) {
                $update_data['user_pass'] = $plain_password;
            }
            // Update role if not overriding an existing administrator unless NAS user is admin
            if ($role_slug !== 'administrator' || user_can($wp_user, 'administrator')) {
                $update_data['role'] = $role_slug;
            }
            wp_update_user($update_data);
            if ($nas_id > 0) {
                update_user_meta($wp_user->ID, 'le_nas_user_id', $nas_id);
            }
            if (!empty($nas_user['phone'])) {
                update_user_meta($wp_user->ID, 'phone', sanitize_text_field($nas_user['phone']));
            }
            $updated_user = function_exists('get_userdata') ? get_userdata($wp_user->ID) : null;
            if (!$updated_user && function_exists('get_user_by')) {
                $updated_user = get_user_by('id', $wp_user->ID);
            }
            return $updated_user ?: $wp_user;
        } else {
            // Check if email is already used by an unrelated user; if so, make unique
            if (email_exists($email_to_use)) {
                $email_to_use = $clean_username . '.' . $nas_id . '@leadingedge.com.bd';
            }

            $password_to_set = !empty($plain_password) ? $plain_password : wp_generate_password(24, true, true);

            $userdata = array(
                'user_login'   => $clean_username,
                'user_pass'    => $password_to_set,
                'user_email'   => $email_to_use,
                'display_name' => $display_name,
                'first_name'   => $display_name,
                'role'         => $role_slug,
            );

            $new_user_id = wp_insert_user($userdata);
            if (is_wp_error($new_user_id)) {
                // If login already exists error (case sensitivity fallback), try fetching it
                $fallback = get_user_by('login', $clean_username);
                if ($fallback) {
                    if ($nas_id > 0) {
                        update_user_meta($fallback->ID, 'le_nas_user_id', $nas_id);
                    }
                    return $fallback;
                }
                return $new_user_id;
            }

            if ($nas_id > 0) {
                update_user_meta($new_user_id, 'le_nas_user_id', $nas_id);
            }
            if (!empty($nas_user['phone'])) {
                update_user_meta($new_user_id, 'phone', sanitize_text_field($nas_user['phone']));
            }

            $created_user = function_exists('get_userdata') ? get_userdata($new_user_id) : null;
            if (!$created_user && function_exists('get_user_by')) {
                $created_user = get_user_by('id', $new_user_id);
            }
            if (!$created_user) {
                $created_user = get_user_by('login', $clean_username);
            }

            return $created_user ?: new WP_Error('user_fetch_failed', 'User inserted but could not be loaded.');
        }
    }

    /**
     * Query all active staff users from software database and publish/sync them into WordPress wp_users
     */
    public function sync_all_software_users_to_wp() {
        $staff = $this->get_all_staff_users();
        if (empty($staff) || !is_array($staff)) {
            return array('total' => 0, 'created' => 0, 'updated' => 0, 'errors' => array());
        }

        $created = 0;
        $updated = 0;
        $errors = array();

        foreach ($staff as $u) {
            if (empty($u['is_active'])) {
                continue;
            }
            $clean_username = sanitize_user($u['username'] ?? '', true);
            if (empty($clean_username)) {
                continue;
            }

            $exists_before = get_user_by('login', $clean_username);
            $res = $this->publish_user_to_wp($u, null);
            if (is_wp_error($res)) {
                $errors[] = 'User ' . $clean_username . ': ' . $res->get_error_message();
            } else {
                if ($exists_before) {
                    $updated++;
                } else {
                    $created++;
                }
            }
        }

        return array(
            'total'   => count($staff),
            'created' => $created,
            'updated' => $updated,
            'errors'  => $errors,
        );
    }
}


