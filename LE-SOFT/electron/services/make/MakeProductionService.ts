/**
 * MakeProductionService.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Authoritative Server-Side Production Stage State Machine for MAKE V1.
 * 
 * Enforces the Canonical 8-Stage Manufacturing Workflow:
 *  1. Work in process
 *  2. Production On Going
 *  3. Primary QC
 *  4. Color Ongoing (oven)
 *  5. QC Final
 *  6. Packaging
 *  7. Ready to Ship
 *  8. Delivered
 * 
 * Rules:
 *  - Sequential transition only: S(n) -> S(n+1). Skipping is strictly rejected.
 *  - Backward-compatible mapping for historical variants (e.g. legacy 6-stage display).
 *  - Photographic verification supported for inspection stages.
 */

import { supabase } from '../../supabase';
import { DurableOutboxService } from '../outbox/DurableOutboxService';

export const CANONICAL_PRODUCTION_STAGES = [
    'Work in process',
    'Production On Going',
    'Primary QC',
    'Color Ongoing (oven)',
    'QC Final',
    'Packaging',
    'Ready to Ship',
    'Delivered'
] as const;

export type CanonicalStage = typeof CANONICAL_PRODUCTION_STAGES[number];

// Backward-compatibility mapping from legacy stage strings to canonical stage indices
const LEGACY_STAGE_INDEX_MAP: Record<string, number> = {
    // 8 Canonical stages
    'Work in process': 0,
    'Production On Going': 1,
    'Primary QC': 2,
    'Color Ongoing (oven)': 3,
    'QC Final': 4,
    'Packaging': 5,
    'Ready to Ship': 6,
    'Delivered': 7,

    // Historical variants & WordPress plugin variants
    'Color Ongoing': 3,
    'Color Ongoing (Oven)': 3,
    'Color ongoing': 3,
    'In Production': 1,
    'Production Ongoing': 1,
    'Work In Progress': 0,
    'WIP': 0,
    'Completed': 7,

    // Historical 6-stage fallback mapping
    'Cutting & Woodworking': 0,
    'Metalwork': 1,
    'Polish & Paint': 3,
    'Upholstery': 1,
    'Packaging & QC': 4,
    'Dispatch': 6
};

export interface StageTransitionResult {
    allowed: boolean;
    error?: string;
    currentStageIndex: number;
    targetStageIndex: number;
}

export class MakeProductionService {
    private static supportsCurrentStagePhoto: boolean | null = null;

    public static setSupportsCurrentStagePhoto(supported: boolean | null): void {
        MakeProductionService.supportsCurrentStagePhoto = supported;
    }

    public static getSupportsCurrentStagePhoto(): boolean | null {
        return MakeProductionService.supportsCurrentStagePhoto;
    }

    public static isMissingColumnError(err: any, colName: string): boolean {
        if (!err) return false;
        const msg = String(err.message || '').toLowerCase();
        const details = String(err.details || '').toLowerCase();
        const code = String(err.code || '');
        const target = colName.toLowerCase();

        return (
            code === 'PGRST204' ||
            code === '42703' ||
            msg.includes(target) ||
            details.includes(target) ||
            msg.includes(`could not find the '${target}' column`) ||
            msg.includes(`column make_orders.${target} does not exist`) ||
            details.includes(`column ${target} does not exist`)
        );
    }

    /**
     * Resolves the canonical stage index (0-5) for any stage string (canonical or legacy).
     * Returns -1 if the stage string is not recognized.
     */
    public static getStageIndex(stageName?: string | null): number {
        if (!stageName) return -1;
        const trimmed = stageName.trim();
        if (trimmed in LEGACY_STAGE_INDEX_MAP) {
            return LEGACY_STAGE_INDEX_MAP[trimmed];
        }
        // Case-insensitive lookup fallback
        const lower = trimmed.toLowerCase();
        for (const [key, idx] of Object.entries(LEGACY_STAGE_INDEX_MAP)) {
            if (key.toLowerCase() === lower) return idx;
        }
        return -1;
    }

    /**
     * Authoritatively validates whether an order can advance from its current status to targetStage.
     */
    public static validateTransition(
        currentStatus: string | null | undefined,
        targetStage: string,
        options?: { productionHold?: boolean; adminApprovalStatus?: string | null }
    ): StageTransitionResult {
        const curIdx = this.getStageIndex(currentStatus);
        const targetIdx = this.getStageIndex(targetStage);
        const normCurrent = String(currentStatus || '').trim().toLowerCase();

        if (normCurrent === 'cancelled' || normCurrent === 'canceled') {
            return {
                allowed: false,
                error: 'Cannot advance production stage: Order has been cancelled.',
                currentStageIndex: curIdx,
                targetStageIndex: targetIdx
            };
        }

        if (options?.productionHold && options.adminApprovalStatus !== 'approved') {
            return {
                allowed: false,
                error: 'Order is on Production Hold due to outstanding balance. Administrator approval is required before factory production can proceed.',
                currentStageIndex: curIdx,
                targetStageIndex: targetIdx
            };
        }

        if (targetIdx === -1) {
            return {
                allowed: false,
                error: `Invalid production stage: "${targetStage}". Must be one of: ${CANONICAL_PRODUCTION_STAGES.join(', ')}.`,
                currentStageIndex: curIdx,
                targetStageIndex: targetIdx
            };
        }

        // If order has not entered factory production yet (e.g. Placed, sales_approved, Draft)
        if (curIdx === -1) {
            if (targetIdx !== 0) {
                return {
                    allowed: false,
                    error: `Initial production stage must be "${CANONICAL_PRODUCTION_STAGES[0]}". Cannot start at "${targetStage}".`,
                    currentStageIndex: curIdx,
                    targetStageIndex: targetIdx
                };
            }
            return { allowed: true, currentStageIndex: curIdx, targetStageIndex: targetIdx };
        }

        // Strictly sequential transition: targetIdx must be curIdx + 1
        if (targetIdx > curIdx + 1) {
            const nextRequiredStage = CANONICAL_PRODUCTION_STAGES[curIdx + 1] || 'Completed';
            return {
                allowed: false,
                error: `Stages must be updated sequentially. Next required stage is "${nextRequiredStage}". You cannot skip to "${targetStage}".`,
                currentStageIndex: curIdx,
                targetStageIndex: targetIdx
            };
        }

        // Disallow moving backwards unless explicitly requested (e.g. rework)
        if (targetIdx < curIdx) {
            return {
                allowed: false,
                error: `Cannot regress production stage backwards from index ${curIdx} to ${targetIdx} without supervisor rework authorization.`,
                currentStageIndex: curIdx,
                targetStageIndex: targetIdx
            };
        }

        // If targetIdx === curIdx, allowed (updating notes/photos on same stage)
        return { allowed: true, currentStageIndex: curIdx, targetStageIndex: targetIdx };
    }

    /**
     * Executes the stage transition in the database and dispatches notifications.
     * Aliased as addProductionUpdate for foreign-key validation and production workflow consumers.
     */
    public static async addProductionUpdate(params: {
        orderId: number | string;
        targetStage: string;
        note?: string;
        photoUrl?: string | null;
        actorName: string;
        actorRole: string;
        actorUserId?: number | null;
        expectedUpdatedAt?: string | null;
        expectedVersion?: number | null;
    }): Promise<{ success: boolean; stage: string; photo_url: string | null; conflict?: boolean; current_updated_at?: string | null; current_version?: number | null; error?: string }> {
        return this.advanceOrderStage(params);
    }

    public static async advanceOrderStage(params: {
        orderId: number | string;
        targetStage: string;
        note?: string;
        photoUrl?: string | null;
        actorName: string;
        actorRole: string;
        actorUserId?: number | null;
        expectedUpdatedAt?: string | null;
        expectedVersion?: number | null;
    }): Promise<{ success: boolean; stage: string; photo_url: string | null; conflict?: boolean; current_updated_at?: string | null; current_version?: number | null; error?: string }> {
        const { orderId, targetStage, note, photoUrl, actorName, actorRole, actorUserId, expectedUpdatedAt, expectedVersion } = params;

        // 1. Fetch current order from primary Supabase source of truth
        let order: any = null;
        const { data: remoteOrder, error: fetchErr } = await supabase
            .from('make_orders')
            .select('*')
            .eq('id', orderId)
            .maybeSingle();

        if (remoteOrder) {
            order = remoteOrder;
        } else {
            // Parent order not found in Supabase database.
            // Check if parent order is currently staged/pending in the Durable Outbox!
            const outbox = DurableOutboxService.getInstance();
            const pendingParent = outbox.findPendingOrderOperation(orderId);

            if (pendingParent) {
                // Parent order is pending remote commitment in Supabase.
                // Do NOT issue a direct insert to Supabase, which would violate foreign-key constraint 23503!
                // Instead, defer this stage update in the Durable Outbox with strict dependency ordering.
                const roleLabel = actorRole || 'Factory Manager';
                const formattedActor = `${actorName} (${roleLabel})`;
                const finalPhotoUrl = photoUrl || (pendingParent.payload as any)?.current_stage_photo || null;

                const deferredUpdateRow = {
                    order_id: orderId,
                    status: targetStage,
                    stage: targetStage,
                    note: note || '',
                    photo_url: finalPhotoUrl,
                    photo_urls: finalPhotoUrl ? [finalPhotoUrl] : [],
                    updated_by: formattedActor
                };

                const deferredOrderUpdates: any = {
                    status: targetStage,
                    current_stage: targetStage,
                    updated_at: new Date().toISOString(),
                    factory_manager_name: actorName,
                    factory_manager_id: actorUserId || null
                };
                if (finalPhotoUrl && MakeProductionService.supportsCurrentStagePhoto !== false) {
                    deferredOrderUpdates.current_stage_photo = finalPhotoUrl;
                }

                const childUpdateOpId = outbox.enqueueSingle({
                    entityType: 'make_order_updates',
                    operation: 'insert',
                    payload: deferredUpdateRow,
                    dependencyOpId: pendingParent.id,
                    target: 'both'
                });

                outbox.enqueueSingle({
                    entityType: 'make_orders',
                    operation: 'update',
                    payload: deferredOrderUpdates,
                    filter: [{ column: 'id', value: orderId }],
                    dependencyOpId: childUpdateOpId,
                    target: 'both'
                });

                console.warn(`[MakeProductionService] Parent order ${orderId} is pending in durable outbox. Deferred stage update "${targetStage}" with dependency op ${pendingParent.id}.`);
                return {
                    success: true,
                    stage: targetStage,
                    photo_url: finalPhotoUrl,
                    error: undefined
                };
            }

            return {
                success: false,
                stage: targetStage,
                photo_url: null,
                error: `Parent order "${orderId}" does not exist in database or pending outbox.`
            };
        }

        // 1.5 Terminal state & optimistic concurrency checks
        const orderStatusNorm = String(order.status || '').trim().toLowerCase();
        const orderApprovalNorm = String(order.approval_status || '').trim().toLowerCase();
        if (orderStatusNorm === 'cancelled' || orderStatusNorm === 'canceled' || orderApprovalNorm === 'cancelled') {
            return {
                success: false,
                stage: targetStage,
                photo_url: null,
                error: 'Cannot advance production stage: Order has been cancelled.'
            };
        }
        if (expectedVersion !== undefined && expectedVersion !== null && Number(order.current_version || 1) !== Number(expectedVersion)) {
            return {
                success: false,
                stage: targetStage,
                photo_url: null,
                conflict: true,
                current_updated_at: order.updated_at || null,
                current_version: Number(order.current_version || 1),
                error: `Conflict: Order is now at version v${order.current_version || 1} (expected v${expectedVersion}). Refresh and retry.`
            };
        }
        if (expectedUpdatedAt && order.updated_at && String(order.updated_at) !== String(expectedUpdatedAt)) {
            return {
                success: false,
                stage: targetStage,
                photo_url: null,
                conflict: true,
                current_updated_at: order.updated_at,
                current_version: Number(order.current_version || 1),
                error: 'Conflict: Order was modified by another user. Refresh and retry.'
            };
        }

        // 2. Enforce Production Hold: If order is on hold and admin has not approved, reject transition
        if (order.production_hold && order.admin_approval_status !== 'approved') {
            const dueMsg = order.amount_due ? ` (Outstanding balance: ৳${Number(order.amount_due).toLocaleString()})` : '';
            return {
                success: false,
                stage: targetStage,
                photo_url: null,
                error: `Cannot advance production stage: Order is on Production Hold${dueMsg}. Administrator approval is required to proceed.`
            };
        }

        const normalizedRole = String(actorRole || '').trim().toLowerCase();
        const isFactoryActor = ['factory_manager', 'factory manager', 'factory'].includes(normalizedRole);
        const isStartingProduction = MakeProductionService.getStageIndex(order.status || order.current_stage) < 0 && targetStage === CANONICAL_PRODUCTION_STAGES[0];
        if (isFactoryActor && isStartingProduction) {
            if (order.approval_status !== 'sales_approved') {
                return { success: false, stage: targetStage, photo_url: null, error: 'Salesperson approval is required before the factory can start production.' };
            }
            if (Number(order.amount_due || 0) > 0 && order.admin_approval_status !== 'approved') {
                return { success: false, stage: targetStage, photo_url: null, error: `This order still has a due balance of ৳${Number(order.amount_due).toLocaleString()}. Payment or admin release approval is required before production.` };
            }
        }

        // 3. Validate transition
        const validation = this.validateTransition(order.status, targetStage, {
            productionHold: order.production_hold,
            adminApprovalStatus: order.admin_approval_status
        });
        if (!validation.allowed) {
            return { success: false, stage: targetStage, photo_url: null, error: validation.error };
        }

        // 3. Photo requirement check for stages 0 through 4 (Stages 1-5 in 1-based indexing)
        if (validation.targetStageIndex >= 0 && validation.targetStageIndex <= 4) {
            const hasPhoto = !!photoUrl || !!order.current_stage_photo;
            // Encourage photo verification
            if (!hasPhoto && !note) {
                return {
                    success: false,
                    stage: targetStage,
                    photo_url: null,
                    error: `Stage "${targetStage}" requires either a completion photo or explanatory notes.`
                };
            }
        }

        const roleLabel = actorRole || 'Factory Manager';
        const formattedActor = `${actorName} (${roleLabel})`;
        let finalPhotoUrl = photoUrl || order.current_stage_photo || null;
        if (!finalPhotoUrl) {
            try {
                const { data: latestUpdate } = await supabase
                    .from('make_order_updates')
                    .select('photo_url')
                    .eq('order_id', orderId)
                    .not('photo_url', 'is', null)
                    .order('created_at', { ascending: false })
                    .limit(1)
                    .maybeSingle();
                if (latestUpdate?.photo_url) {
                    finalPhotoUrl = latestUpdate.photo_url;
                }
            } catch {
                // Non-fatal query fallback
            }
        }

        // 4. Record stage update in make_order_updates
        const updateTimestamp = new Date().toISOString();
        const updateRow: any = {
            order_id: orderId,
            status: targetStage,
            stage: targetStage,
            note: note || '',
            photo_url: finalPhotoUrl,
            photo_urls: finalPhotoUrl ? [finalPhotoUrl] : [],
            updated_by: formattedActor
        };
        const { data: insertedUpdate, error: insErr } = await (async () => {
            const q: any = supabase.from('make_order_updates').insert(updateRow);
            if (q && typeof q.select === 'function') {
                const s = q.select('id');
                if (s && typeof s.maybeSingle === 'function') return await s.maybeSingle();
                return await s;
            }
            return await q;
        })();
        if (insErr) {
            console.error('[MakeProductionService] Failed to insert update:', insErr);
            // Fail closed: propagate actual persistence failure; DO NOT update order or imply success
            return {
                success: false,
                stage: targetStage,
                photo_url: finalPhotoUrl,
                error: `Failed to insert production update: ${insErr.message}`
            };
        }
        const insertedUpdateId = Array.isArray(insertedUpdate) ? insertedUpdate[0]?.id : insertedUpdate?.id;

        // 5. Update make_orders table
        const baseOrderUpdates: any = {
            status: targetStage,
            current_stage: targetStage,
            updated_at: updateTimestamp
        };
        if (actorUserId) {
            baseOrderUpdates.factory_manager_id = actorUserId;
        }
        baseOrderUpdates.factory_manager_name = actorName;

        const orderUpdates = { ...baseOrderUpdates };
        if (finalPhotoUrl && MakeProductionService.supportsCurrentStagePhoto !== false) {
            orderUpdates.current_stage_photo = finalPhotoUrl;
        }

        const executeOrderUpdate = async (payloadToWrite: any) => {
            let query: any = supabase
                .from('make_orders')
                .update(payloadToWrite)
                .eq('id', orderId);
            if (expectedUpdatedAt && typeof query.eq === 'function') {
                query = query.eq('updated_at', expectedUpdatedAt);
                if (typeof query.select === 'function') {
                    return await query.select('id');
                }
            }
            return await query;
        };

        let updateRes: any = await executeOrderUpdate(orderUpdates);
        let updErr = updateRes?.error;

        // Safe fallback: If make_orders update failed because 'current_stage_photo' column is absent in schema cache
        if (updErr && orderUpdates.current_stage_photo && MakeProductionService.isMissingColumnError(updErr, 'current_stage_photo')) {
            console.warn(`[MakeProductionService] 'current_stage_photo' not found on make_orders schema. Retrying update without optional column while preserving photo in make_order_updates.`);
            MakeProductionService.supportsCurrentStagePhoto = false;
            delete orderUpdates.current_stage_photo;

            updateRes = await executeOrderUpdate(orderUpdates);
            updErr = updateRes?.error;
        } else if (!updErr && orderUpdates.current_stage_photo) {
            MakeProductionService.supportsCurrentStagePhoto = true;
        }

        if (!updErr && expectedUpdatedAt && Array.isArray(updateRes?.data) && updateRes.data.length === 0) {
            if (insertedUpdateId) {
                try {
                    await supabase.from('make_order_updates').delete().eq('id', insertedUpdateId);
                } catch {}
            }
            return {
                success: false,
                stage: targetStage,
                photo_url: finalPhotoUrl,
                conflict: true,
                error: 'Conflict: Order was modified concurrently while advancing production stage. Refresh and retry.'
            };
        }

        if (updErr) {
            if (insertedUpdateId) {
                try {
                    await supabase.from('make_order_updates').delete().eq('id', insertedUpdateId);
                } catch {}
            }
            return {
                success: false,
                stage: targetStage,
                photo_url: finalPhotoUrl,
                error: `Failed to update order record: ${updErr.message}`
            };
        }

        // 6. Send real-time notification to Salesman and Designer
        try {
            const furnitureTitle = order.furniture_name || `Order #${orderId}`;
            const notifTitle = `Stage Update: ${furnitureTitle} → ${targetStage}`;
            const notifMsg = `${actorName} advanced order #${order.order_number || orderId} to "${targetStage}".${note ? ` Note: ${note}` : ''}`;

            const recipients: number[] = [];
            if (order.salesman_id && typeof order.salesman_id === 'number') {
                recipients.push(order.salesman_id);
            }

            if (recipients.length > 0) {
                const notifRows = recipients.map(rid => ({
                    title: notifTitle,
                    message: notifMsg,
                    recipient_id: rid,
                    sender_id: actorUserId || null,
                    action_path: '/make/track',
                    action_label: 'View Order',
                    metadata: {
                        order_id: orderId,
                        stage: targetStage,
                        photo_url: finalPhotoUrl
                    }
                }));
                await supabase.from('notifications').insert(notifRows);
            }
        } catch (notifErr) {
            console.warn('[MakeProductionService] Notification insert non-fatal error:', notifErr);
        }

        return {
            success: true,
            stage: targetStage,
            photo_url: finalPhotoUrl
        };
    }
}
