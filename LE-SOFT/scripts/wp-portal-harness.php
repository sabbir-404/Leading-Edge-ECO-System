<?php
/**
 * Standalone PHP 8.3 WordPress-shim harness for executing the REAL
 * LEMakeNasDbClient and LEMakeApiController classes against a live local
 * PostgREST instance (127.0.0.1:3001 / host.docker.internal:3001).
 *
 * Used strictly by automated local cross-system verification
 * (scripts/verify-make-portal-cross-system.cjs). Never deployed to WordPress.
 */

define('ABSPATH', '/plugin/');
define('HOUR_IN_SECONDS', 3600);

// Minimal in-memory WordPress state persisted across invocations via JSON file
$STATE_FILE = getenv('WP_HARNESS_STATE_FILE') ?: '/tmp/le_wp_harness_state.json';
$WP_STATE = file_exists($STATE_FILE)
    ? (json_decode(file_get_contents($STATE_FILE), true) ?: array())
    : array();
if (!isset($WP_STATE['options'])) $WP_STATE['options'] = array();
if (!isset($WP_STATE['transients'])) $WP_STATE['transients'] = array();
if (!isset($WP_STATE['users'])) $WP_STATE['users'] = array();
if (!isset($WP_STATE['user_meta'])) $WP_STATE['user_meta'] = array();
if (!isset($WP_STATE['next_user_id'])) $WP_STATE['next_user_id'] = 100;
if (!isset($WP_STATE['current_user_id'])) $WP_STATE['current_user_id'] = 0;

function harness_save_state() {
    global $WP_STATE, $STATE_FILE;
    file_put_contents($STATE_FILE, json_encode($WP_STATE, JSON_PRETTY_PRINT));
}

$ROLE_CAPS = array(
    'administrator' => array(
        'administrator' => true, 'manage_options' => true, 'access_make_sales_portal' => true,
        'create_make_orders' => true, 'approve_make_orders' => true, 'set_make_pricing' => true,
        'update_production_status' => true, 'modify_all_make_data' => true,
        'make_record_payment' => true, 'request_make_production_approval' => true,
        'read_make_costing_requests' => true, 'read_all_make_costing_requests' => true,
        'create_make_costing_request' => true, 'price_make_costing_request' => true,
        'delete_make_costing_request' => true, 'place_order_from_costing_request' => true,
    ),
    'make_designer' => array(
        'make_designer' => true, 'access_make_sales_portal' => true, 'create_make_orders' => true,
        'approve_make_orders' => true, 'set_make_pricing' => true, 'modify_all_make_data' => true,
        'make_record_payment' => true, 'read_make_costing_requests' => true,
        'read_all_make_costing_requests' => true, 'price_make_costing_request' => true,
    ),
    'make_factory_manager' => array(
        'make_factory_manager' => true, 'access_make_sales_portal' => true,
        'update_production_status' => true, 'read_make_costing_requests' => true,
        'read_all_make_costing_requests' => true,
    ),
    'make_salesperson' => array(
        'make_salesperson' => true, 'access_make_sales_portal' => true,
        'create_make_orders' => true, 'approve_make_orders' => true,
        'make_record_payment' => true, 'request_make_production_approval' => true,
        'read_make_costing_requests' => true, 'create_make_costing_request' => true,
        'place_order_from_costing_request' => true,
    ),
    'make_auditor' => array(
        'make_auditor' => true, 'access_make_sales_portal' => true,
        'read_make_costing_requests' => true, 'read_all_make_costing_requests' => true,
    ),
);

class WP_Error {
    private $code;
    private $message;
    private $data;
    public function __construct($code = '', $message = '', $data = '') {
        $this->code = $code;
        $this->message = $message;
        $this->data = $data;
    }
    public function get_error_code() { return $this->code; }
    public function get_error_message() { return $this->message; }
    public function get_error_data() { return $this->data; }
}

function is_wp_error($thing) { return $thing instanceof WP_Error; }

class WP_REST_Response {
    public $data;
    public $status;
    public function __construct($data = null, $status = 200) {
        $this->data = $data;
        $this->status = $status;
    }
    public function get_data() { return $this->data; }
    public function get_status() { return $this->status; }
}

function rest_ensure_response($response) {
    if ($response instanceof WP_REST_Response) return $response;
    return new WP_REST_Response($response, 200);
}

class WP_REST_Request {
    private $params = array();
    private $json = array();
    private $headers = array();
    public function __construct($params = array(), $json = array(), $headers = array()) {
        $this->params = $params;
        $this->json = $json;
        foreach ($headers as $k => $v) $this->headers[strtolower($k)] = $v;
    }
    public function get_param($key) { return $this->params[$key] ?? ($this->json[$key] ?? null); }
    public function get_params() { return array_merge($this->params, $this->json); }
    public function get_json_params() { return $this->json; }
    public function get_body_params() { return $this->params; }
    public function get_header($key) { return $this->headers[strtolower($key)] ?? null; }
    public function get_file_params() { return array(); }
}

class WP_User {
    public $ID = 0;
    public $user_login = '';
    public $user_email = '';
    public $display_name = '';
    public $user_pass = '';
    public $roles = array();
    public function __construct($row = null) {
        if (is_array($row)) {
            $this->ID = intval($row['ID'] ?? 0);
            $this->user_login = (string) ($row['user_login'] ?? '');
            $this->user_email = (string) ($row['user_email'] ?? '');
            $this->display_name = (string) ($row['display_name'] ?? '');
            $this->user_pass = (string) ($row['user_pass'] ?? '');
            $this->roles = array_values((array) ($row['roles'] ?? array()));
        }
    }
    public function exists() { return $this->ID > 0; }
    public function set_role($role) {
        global $WP_STATE;
        $this->roles = array($role);
        if (isset($WP_STATE['users'][$this->ID])) {
            $WP_STATE['users'][$this->ID]['roles'] = $this->roles;
        }
    }
}

function add_action($hook, $cb) {}
function register_rest_route($ns, $route, $args) {}
function get_option($name, $default = false) { global $WP_STATE; return array_key_exists($name, $WP_STATE['options']) ? $WP_STATE['options'][$name] : $default; }
function update_option($name, $val) { global $WP_STATE; $WP_STATE['options'][$name] = $val; return true; }
function get_transient($name) { global $WP_STATE; return $WP_STATE['transients'][$name] ?? false; }
function set_transient($name, $val, $ttl = 0) { global $WP_STATE; $WP_STATE['transients'][$name] = $val; return true; }
function sanitize_text_field($str) { return trim(strip_tags((string) $str)); }
function sanitize_textarea_field($str) { return trim((string) $str); }
function sanitize_email($str) { return filter_var(trim((string) $str), FILTER_SANITIZE_EMAIL) ?: ''; }
function sanitize_user($str, $strict = false) { return preg_replace($strict ? '/[^a-zA-Z0-9_.\-@]/' : '/[^a-zA-Z0-9 _.\-@]/', '', (string) $str); }
function sanitize_file_name($str) { return preg_replace('/[^a-zA-Z0-9._-]/', '_', basename((string) $str)); }
function is_email($str) { return (bool) filter_var((string) $str, FILTER_VALIDATE_EMAIL); }
function esc_html($str) { return htmlspecialchars((string) $str, ENT_QUOTES, 'UTF-8'); }
function esc_url_raw($str) { return trim((string) $str); }
function wp_parse_url($url) { return parse_url($url); }
function wp_json_encode($data) { return json_encode($data); }
function wp_rand($min = 0, $max = 999999) { return random_int($min, $max); }
function wp_generate_password($len = 24) { return bin2hex(random_bytes(max(4, intval($len / 2)))); }
function wp_salt($scheme = 'auth') { return 'lesoft-local-test-salt-' . $scheme . '-2026-deterministic'; }
function wp_create_nonce($action = -1) { return hash('sha256', 'nonce|' . $action); }
function wp_mkdir_p($dir) { return is_dir($dir) || mkdir($dir, 0700, true); }
function site_url() { return 'http://127.0.0.1:8088'; }
function rest_url($path = '') { return 'http://127.0.0.1:8088/wp-json/' . ltrim($path, '/'); }
function add_query_arg($args, $url) { return $url . (strpos($url, '?') === false ? '?' : '&') . http_build_query($args); }
function absint($v) { return abs(intval($v)); }
function current_time($type, $gmt = 0) { return gmdate('c'); }

function get_userdata($id) {
    global $WP_STATE;
    $id = intval($id);
    return isset($WP_STATE['users'][$id]) ? new WP_User($WP_STATE['users'][$id]) : false;
}
function get_user_by($field, $value) {
    global $WP_STATE;
    foreach ($WP_STATE['users'] as $u) {
        if ($field === 'id' && intval($u['ID']) === intval($value)) return new WP_User($u);
        if ($field === 'login' && strtolower($u['user_login']) === strtolower((string) $value)) return new WP_User($u);
        if ($field === 'email' && strtolower($u['user_email']) === strtolower((string) $value)) return new WP_User($u);
    }
    return false;
}
function email_exists($email) {
    $u = get_user_by('email', $email);
    return $u ? $u->ID : false;
}
function get_users($args = array()) {
    global $WP_STATE;
    $out = array();
    foreach ($WP_STATE['users'] as $id => $u) {
        if (!empty($args['meta_key'])) {
            $metaVal = $WP_STATE['user_meta'][$id][$args['meta_key']] ?? null;
            if ((string) $metaVal !== (string) ($args['meta_value'] ?? '')) continue;
        }
        $out[] = new WP_User($u);
        if (!empty($args['number']) && count($out) >= intval($args['number'])) break;
    }
    return $out;
}
function wp_insert_user($data) {
    global $WP_STATE;
    $id = $WP_STATE['next_user_id']++;
    $WP_STATE['users'][$id] = array(
        'ID' => $id,
        'user_login' => $data['user_login'],
        'user_email' => $data['user_email'] ?? '',
        'display_name' => $data['display_name'] ?? $data['user_login'],
        'user_pass' => password_hash($data['user_pass'] ?? wp_generate_password(), PASSWORD_BCRYPT),
        'roles' => array($data['role'] ?? 'make_salesperson'),
    );
    return $id;
}
function wp_update_user($data) {
    global $WP_STATE;
    $id = intval($data['ID'] ?? 0);
    if (!isset($WP_STATE['users'][$id])) return new WP_Error('not_found', 'User not found');
    if (isset($data['display_name'])) $WP_STATE['users'][$id]['display_name'] = $data['display_name'];
    if (isset($data['role'])) $WP_STATE['users'][$id]['roles'] = array($data['role']);
    return $id;
}
function get_user_meta($user_id, $key, $single = false) {
    global $WP_STATE;
    $val = $WP_STATE['user_meta'][intval($user_id)][$key] ?? '';
    return $single ? $val : array($val);
}
function update_user_meta($user_id, $key, $val) {
    global $WP_STATE;
    if (!isset($WP_STATE['user_meta'][intval($user_id)])) $WP_STATE['user_meta'][intval($user_id)] = array();
    $WP_STATE['user_meta'][intval($user_id)][$key] = $val;
    return true;
}
function wp_set_current_user($id) { global $WP_STATE; $WP_STATE['current_user_id'] = intval($id); return wp_get_current_user(); }
function wp_set_auth_cookie($id, $remember = false) {}
function wp_logout() { global $WP_STATE; $WP_STATE['current_user_id'] = 0; }
function is_user_logged_in() { global $WP_STATE; return intval($WP_STATE['current_user_id']) > 0; }
function wp_get_current_user() {
    global $WP_STATE;
    $u = get_userdata($WP_STATE['current_user_id']);
    return $u ?: new WP_User();
}
function user_can($user, $cap) {
    global $ROLE_CAPS;
    if (is_numeric($user)) $user = get_userdata($user);
    if (!$user || !$user->exists()) return false;
    foreach ((array) $user->roles as $role) {
        if ($role === $cap) return true;
        if (!empty($ROLE_CAPS[$role][$cap])) return true;
    }
    return false;
}
function current_user_can($cap) { return user_can(wp_get_current_user(), $cap); }

// Real HTTP transport using PHP cURL / stream context against live local PostgREST
function wp_remote_request($url, $args = array()) {
    $method = strtoupper($args['method'] ?? 'GET');
    $timeout = floatval($args['timeout'] ?? 10);
    $headers = array();
    foreach (($args['headers'] ?? array()) as $k => $v) {
        $headers[] = $k . ': ' . $v;
    }
    $body = isset($args['body']) ? (string) $args['body'] : null;

    if (function_exists('curl_init')) {
        $ch = curl_init($url);
        curl_setopt($ch, CURLOPT_CUSTOMREQUEST, $method);
        curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
        curl_setopt($ch, CURLOPT_HEADER, true);
        curl_setopt($ch, CURLOPT_TIMEOUT, max(1, (int) ceil($timeout)));
        curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 3);
        curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
        if ($body !== null) {
            curl_setopt($ch, CURLOPT_POSTFIELDS, $body);
        }
        $raw = curl_exec($ch);
        if ($raw === false) {
            $err = curl_error($ch);
            curl_close($ch);
            return new WP_Error('http_request_failed', $err ?: 'cURL request failed');
        }
        $code = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $headerSize = curl_getinfo($ch, CURLINFO_HEADER_SIZE);
        curl_close($ch);
        $rawHeaders = substr($raw, 0, $headerSize);
        $respBody = substr($raw, $headerSize);
        $parsedHeaders = array();
        foreach (explode("\r\n", $rawHeaders) as $line) {
            if (strpos($line, ':') !== false) {
                list($hk, $hv) = explode(':', $line, 2);
                $parsedHeaders[strtolower(trim($hk))] = trim($hv);
            }
        }
        return array('response' => array('code' => $code), 'headers' => $parsedHeaders, 'body' => $respBody);
    }

    $ctx = stream_context_create(array(
        'http' => array(
            'method' => $method,
            'header' => implode("\r\n", $headers),
            'content' => $body ?? '',
            'timeout' => $timeout,
            'ignore_errors' => true,
        )
    ));
    $respBody = @file_get_contents($url, false, $ctx);
    if ($respBody === false) {
        return new WP_Error('http_request_failed', 'HTTP request failed');
    }
    $code = 0;
    $parsedHeaders = array();
    foreach (($http_response_header ?? array()) as $line) {
        if (preg_match('#^HTTP/\S+\s+(\d+)#', $line, $m)) $code = intval($m[1]);
        elseif (strpos($line, ':') !== false) {
            list($hk, $hv) = explode(':', $line, 2);
            $parsedHeaders[strtolower(trim($hk))] = trim($hv);
        }
    }
    return array('response' => array('code' => $code), 'headers' => $parsedHeaders, 'body' => $respBody);
}
function wp_remote_get($url, $args = array()) { $args['method'] = 'GET'; return wp_remote_request($url, $args); }
function wp_remote_post($url, $args = array()) { $args['method'] = 'POST'; return wp_remote_request($url, $args); }
function wp_remote_retrieve_response_code($res) { return is_array($res) ? intval($res['response']['code'] ?? 0) : 0; }
function wp_remote_retrieve_body($res) { return is_array($res) ? (string) ($res['body'] ?? '') : ''; }
function wp_remote_retrieve_header($res, $h) { return is_array($res) ? (string) ($res['headers'][strtolower($h)] ?? '') : ''; }

require_once '/plugin/includes/class-nas-db-client.php';
require_once '/plugin/includes/class-api-controller.php';

// Execute one command supplied as JSON on stdin
$inputRaw = stream_get_contents(STDIN);
$cmd = json_decode($inputRaw, true);
if (!is_array($cmd)) {
    fwrite(STDERR, "Invalid JSON input\n");
    exit(2);
}

// Configure options from command if provided
if (isset($cmd['options']) && is_array($cmd['options'])) {
    foreach ($cmd['options'] as $k => $v) update_option($k, $v);
}
if (isset($cmd['act_as_login'])) {
    $u = get_user_by('login', $cmd['act_as_login']);
    if ($u) wp_set_current_user($u->ID);
    else wp_logout();
}

$controller = LEMakeApiController::get_instance();
$action = $cmd['action'] ?? '';
$params = $cmd['params'] ?? array();
$json = $cmd['json'] ?? array();
$headers = $cmd['headers'] ?? array();
$req = new WP_REST_Request($params, $json, $headers);

$result = null;
switch ($action) {
    case 'auth_login':
        $result = $controller->auth_login($req);
        break;
    case 'get_orders':
        $result = $controller->get_orders($req);
        break;
    case 'get_order_details':
        $result = $controller->get_order_details($req);
        break;
    case 'create_order':
        $result = $controller->create_order($req);
        break;
    case 'approve_order_version':
        $result = $controller->approve_order_version($req);
        break;
    case 'reject_order_version':
        $result = $controller->reject_order_version($req);
        break;
    case 'update_stage':
        $result = $controller->update_stage($req);
        break;
    case 'cancel_order':
        $result = $controller->cancel_order($req);
        break;
    case 'get_system_status':
        $result = $controller->get_system_status();
        break;
    case 'sync_check':
        $result = $controller->sync_check();
        break;
    case 'validate_jwt':
        $check = LEMakeNasDbClient::validate_nas_jwt($params['token'] ?? '');
        $result = is_wp_error($check)
            ? new WP_REST_Response(array('valid' => false, 'code' => $check->get_error_code(), 'error' => $check->get_error_message()), 401)
            : new WP_REST_Response(array('valid' => true, 'claims' => $check), 200);
        break;
    default:
        $result = new WP_REST_Response(array('error' => 'Unknown action: ' . $action), 400);
}

harness_save_state();

$status = ($result instanceof WP_REST_Response) ? $result->get_status() : 200;
$data = ($result instanceof WP_REST_Response) ? $result->get_data() : $result;
echo json_encode(array('status' => $status, 'data' => $data), JSON_PRETTY_PRINT) . "\n";
