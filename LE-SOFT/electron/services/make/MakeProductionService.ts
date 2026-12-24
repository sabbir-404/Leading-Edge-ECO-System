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
import { SessionManager } from '../../session-manager';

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
        photoUrls?: string[];
        actorName: string;
        actorRole: string;
        actorUserId?: number | null;
        expectedUpdatedAt?: string | null;
        expectedVersion?: number | null;
    }): Promise<{ success: boolean; stage: string; photo_url: string | null; photo_urls?: string[]; conflict?: boolean; current_updated_at?: string | null; current_version?: number | null; error?: string }> {
        const { orderId, targetStage, note, photoUrl, photoUrls, actorName, actorRole, actorUserId, expectedUpdatedAt, expectedVersion } = params;
        const normalizedPhotoUrls = Array.from(new Set(
            [photoUrl, ...(Array.isArray(photoUrls) ? photoUrls : [])]
                .map((u) => (typeof u === 'string' ? u.trim() : ''))
                .filter(Boolean)
        ));
        const primaryPhotoUrl = normalizedPhotoUrls[0] || null;

        // 1. If the parent order is still pending remote commitment in the Durable Outbox,
        // defer the stage update with strict dependency ordering instead of failing FK checks.
        const outbox = DurableOutboxService.getInstance();
        const pendingParent = outbox.findPendingOrderOperation(orderId);
        if (pendingParent) {
            const roleLabel = actorRole || 'Factory Manager';
            const formattedActor = `${actorName} (${roleLabel})`;
            const finalPhotoUrl = primaryPhotoUrl || (pendingParent.payload as any)?.current_stage_photo || null;
            const finalPhotoUrls = normalizedPhotoUrls.length > 0 ? normalizedPhotoUrls : (finalPhotoUrl ? [finalPhotoUrl] : []);

            const deferredUpdateRow = {
                order_id: orderId,
                status: targetStage,
                stage: targetStage,
                note: note || '',
                photo_url: finalPhotoUrl,
                photo_urls: finalPhotoUrls,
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

        // 2. Require a verified TrueNAS operator session and execute atomically in PostgreSQL
        const sessionToken = SessionManager.getOperatorSessionToken();
        if (!sessionToken) {
            return {
                success: false,
                stage: targetStage,
                photo_url: null,
                error: 'A verified staff session is required to advance production stages.'
            };
        }

        const { data, error } = await supabase.rpc('le_make_desktop_advance_stage', {
            p_session_token: sessionToken,
            p_order_id: Number(orderId),
            p_target_stage: targetStage,
            p_note: note?.trim() || null,
            p_photo_url: primaryPhotoUrl,
            p_expected_updated_at: expectedUpdatedAt || null,
            p_expected_version: expectedVersion ?? null
        });

        if (error || !data?.success) {
            const code = String(error?.code || '');
            const msg = String(error?.message || '');
            if (code === '40001' || code === 'PT409') {
                return {
                    success: false,
                    stage: targetStage,
                    photo_url: null,
                    conflict: true,
                    error: msg || 'Conflict: Order was modified concurrently while advancing production stage. Refresh and retry.'
                };
            }
            if (code === '42501') {
                return {
                    success: false,
                    stage: targetStage,
                    photo_url: null,
                    error: msg || 'Forbidden: your current session cannot advance this production stage.'
                };
            }
            if (code === 'P0002') {
                return {
                    success: false,
                    stage: targetStage,
                    photo_url: null,
                    error: `Parent order "${orderId}" does not exist in database or pending outbox.`
                };
            }
            if (code === '22023') {
                return {
                    success: false,
                    stage: targetStage,
                    photo_url: null,
                    error: msg || 'Invalid production stage transition.'
                };
            }
            return {
                success: false,
                stage: targetStage,
                photo_url: null,
                error: msg || 'Failed to advance production stage.'
            };
        }

        const canonicalStage = String(data.stage || targetStage);
        const finalPhotoUrl = data.photo_url ? String(data.photo_url) : primaryPhotoUrl;
        const finalPhotoUrls = normalizedPhotoUrls.length > 0
            ? normalizedPhotoUrls
            : (finalPhotoUrl ? [finalPhotoUrl] : []);

        // Persist additional stage photos when multiple images were attached to the stage update.
        if (finalPhotoUrls.length > 1) {
            try {
                const { data: latestUpdates } = await supabase
                    .from('make_order_updates')
                    .select('id, photo_url, photo_urls')
                    .eq('order_id', Number(orderId))
                    .eq('status', canonicalStage)
                    .order('id', { ascending: false })
                    .limit(1);
                const latestRow = Array.isArray(latestUpdates) ? latestUpdates[0] : null;
                if (latestRow?.id) {
                    await supabase
                        .from('make_order_updates')
                        .update({ photo_url: finalPhotoUrls[0], photo_urls: finalPhotoUrls })
                        .eq('id', latestRow.id);
                }
            } catch (multiPhotoErr) {
                console.warn('[MakeProductionService] Multi-photo update non-fatal error:', multiPhotoErr);
            }
        }

        // 3. Best-effort post-commit notification to Salesman (never alters order/ledger state)
        try {
            const furnitureTitle = data.furniture_name || `Order #${orderId}`;
            const notifTitle = `Stage Update: ${furnitureTitle} → ${canonicalStage}`;
            const notifMsg = `${actorName} advanced order #${data.order_number || orderId} to "${canonicalStage}".${note ? ` Note: ${note}` : ''}`;

            const recipients: number[] = [];
            if (data.salesman_id && typeof data.salesman_id === 'number') {
                recipients.push(data.salesman_id);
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
                        stage: canonicalStage,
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
            stage: canonicalStage,
            photo_url: finalPhotoUrl,
            photo_urls: finalPhotoUrls
        };
    }
}
