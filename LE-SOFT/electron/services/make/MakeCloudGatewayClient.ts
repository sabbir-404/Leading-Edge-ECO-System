type GatewayCall = { method: string; args: any[] };
const MAX_RESULT_ROWS = 1000;

const ALLOWED_TABLES = new Set([
    'users', 'user_groups',
    'make_products', 'make_product_categories', 'make_product_specifications', 'make_product_sizes',
    'make_product_colors', 'make_product_category_links', 'make_product_specification_links',
    'make_product_size_links', 'make_product_color_links', 'make_product_images', 'make_costing_requests',
    'make_costing_request_items', 'make_orders', 'make_order_items', 'make_order_parts',
    'make_order_payments', 'make_order_updates', 'make_order_versions', 'make_order_approvals',
    'make_order_alteration_log'
]);

const ALLOWED_METHODS = new Set([
    'select', 'insert', 'update', 'upsert', 'delete', 'eq', 'neq', 'gt', 'gte', 'lt', 'lte',
    'in', 'is', 'contains', 'containedBy', 'overlaps', 'match', 'filter', 'or', 'not',
    'order', 'limit', 'range', 'single', 'maybeSingle'
]);

/** Minimal PostgREST fluent-query adapter for server-authorized cloud fallback. */
class GatewayQuery implements PromiseLike<any> {
    private readonly calls: GatewayCall[];
    private executed?: Promise<any>;

    constructor(private readonly client: MakeCloudGatewayClient, private readonly table: string, calls: GatewayCall[] = []) {
        this.calls = calls;
    }

    private add(method: string, args: any[]): GatewayQuery {
        if (!ALLOWED_METHODS.has(method)) throw new Error(`Unsupported cloud query method: ${method}`);
        if (method === 'select' && typeof args[0] === 'string' && args[0].length > 12000) throw new Error('Cloud query selection is too long.');
        if (method === 'limit' && Number(args[0]) > MAX_RESULT_ROWS) args[0] = MAX_RESULT_ROWS;
        this.calls.push({ method, args });
        return this;
    }

    select(...args: any[]) { return this.add('select', args); }
    insert(...args: any[]) { return this.add('insert', args); }
    update(...args: any[]) { return this.add('update', args); }
    upsert(...args: any[]) { return this.add('upsert', args); }
    delete(...args: any[]) { return this.add('delete', args); }
    eq(...args: any[]) { return this.add('eq', args); }
    neq(...args: any[]) { return this.add('neq', args); }
    gt(...args: any[]) { return this.add('gt', args); }
    gte(...args: any[]) { return this.add('gte', args); }
    lt(...args: any[]) { return this.add('lt', args); }
    lte(...args: any[]) { return this.add('lte', args); }
    in(...args: any[]) { return this.add('in', args); }
    is(...args: any[]) { return this.add('is', args); }
    contains(...args: any[]) { return this.add('contains', args); }
    containedBy(...args: any[]) { return this.add('containedBy', args); }
    overlaps(...args: any[]) { return this.add('overlaps', args); }
    match(...args: any[]) { return this.add('match', args); }
    filter(...args: any[]) { return this.add('filter', args); }
    or(...args: any[]) { return this.add('or', args); }
    not(...args: any[]) { return this.add('not', args); }
    order(...args: any[]) { return this.add('order', args); }
    limit(...args: any[]) { return this.add('limit', args); }
    range(...args: any[]) { return this.add('range', args); }
    single(...args: any[]) { return this.add('single', args); }
    maybeSingle(...args: any[]) { return this.add('maybeSingle', args); }

    then<TResult1 = any, TResult2 = never>(
        onfulfilled?: ((value: any) => TResult1 | PromiseLike<TResult1>) | null,
        onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null,
    ): Promise<TResult1 | TResult2> {
        if (!this.executed) this.executed = this.client.execute(this.table, this.calls);
        return this.executed.then(onfulfilled, onrejected);
    }
}

export class MakeCloudGatewayClient {
    constructor(
        private readonly projectUrl: string,
        private readonly publishableKey: string,
        private readonly getAccessToken: () => Promise<string | null>,
        private readonly fetcher: typeof fetch = (...args) => globalThis.fetch(...args),
        private readonly getFailoverEpoch?: () => Promise<string | number | null> | (string | number | null),
    ) {}

    from(table: string): any {
        if (!ALLOWED_TABLES.has(table)) throw new Error(`Table ${table} is not available through the cloud staff gateway.`);
        return new GatewayQuery(this, table);
    }

    async execute(table: string, calls: GatewayCall[]): Promise<any> {
        const token = await this.getAccessToken();
        if (!token) return { data: null, error: { code: 'AUTH_REQUIRED', message: 'Sign in again to use cloud database failover.' }, status: 401, statusText: 'Unauthorized' };
        try {
            const headers: Record<string, string> = {
                apikey: this.publishableKey,
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
                'x-client-info': 'LE-SOFT-MAKE-gateway'
            };
            if (this.getFailoverEpoch) {
                const epoch = await this.getFailoverEpoch();
                if (epoch !== null && epoch !== undefined && String(epoch).trim() !== '') {
                    headers['x-failover-epoch'] = String(epoch);
                }
            }

            const response = await this.fetcher(`${this.projectUrl.replace(/\/$/, '')}/functions/v1/make-data-gateway`, {
                method: 'POST',
                headers,
                body: JSON.stringify({ table, calls }),
                signal: AbortSignal.timeout(30000)
            });
            const body = await response.json().catch(() => ({}));
            if (!response.ok || body.error) {
                return {
                    data: null,
                    error: body.error || { code: `HTTP_${response.status}`, message: `Cloud database gateway rejected the request (${response.status}).` },
                    status: response.status,
                    statusText: response.statusText
                };
            }
            return { data: body.data ?? null, error: null, status: response.status, statusText: response.statusText, count: body.count ?? null };
        } catch (error: any) {
            return {
                data: null,
                error: { code: error?.name === 'TimeoutError' ? 'ETIMEDOUT' : 'GATEWAY_NETWORK_ERROR', message: error?.message || 'Cloud database gateway request failed.' },
                status: 0,
                statusText: 'Network Error'
            };
        }
    }
}
