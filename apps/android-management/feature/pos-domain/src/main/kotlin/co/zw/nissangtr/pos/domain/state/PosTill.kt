package co.zw.nissangtr.pos.domain.state

import co.zw.nissangtr.pos.domain.error.PosError
import co.zw.nissangtr.pos.domain.model.ApprovalRequest
import co.zw.nissangtr.pos.domain.model.CashMovementKind
import co.zw.nissangtr.pos.domain.model.DenominationCount
import co.zw.nissangtr.pos.domain.model.HandoverOperator
import co.zw.nissangtr.pos.domain.model.Money
import co.zw.nissangtr.pos.domain.model.PosWarehouse
import co.zw.nissangtr.pos.domain.model.ReasonAction
import co.zw.nissangtr.pos.domain.model.ReasonCode
import co.zw.nissangtr.pos.domain.model.TillCloseResult
import co.zw.nissangtr.pos.domain.model.TillSession
import co.zw.nissangtr.pos.domain.model.TillStatus

/*
 * Till sessions (Blueprint §10.2 Till gateway, delta D-016). A sale needs an open till: the cart is
 * attached to it, so the invoice's cash counts towards the drawer's expected total. Closing is a
 * blind denominated count; the server works out expected cash and the variance, and a variance
 * waits for a manager. Cash leaving the drawer and handovers are manager actions (§10.10: a fresh
 * sign-in per action, never cached).
 */

enum class TillDialog { CashIn, CashOut, Handover, Close }

data class TillPanel(
    /** False when the device has no till backend (previews, tests): selling is not gated. */
    val enforced: Boolean = false,
    val loaded: Boolean = false,
    val session: TillSession? = null,
    val sessions: List<TillSession> = emptyList(),
    val warehouses: List<PosWarehouse> = emptyList(),
    val selectedWarehouseId: String? = null,
    val activeDialogSessionId: String? = null,
    val busy: Boolean = false,
    val history: List<TillSession>? = null,
    val reasons: Map<String, List<ReasonCode>> = emptyMap(),
    val operators: List<HandoverOperator>? = null,
    val dialog: TillDialog? = null,
    val closeResult: TillCloseResult? = null,
    /** The count did not match: the server wants a variance reason before it accepts the close. */
    val needsVarianceReason: Boolean = false,
) {
    val allSessions: List<TillSession>
        get() = sessions.ifEmpty { listOfNotNull(session) }

    val openSessions: List<TillSession>
        get() = allSessions.filter { it.status == TillStatus.Open }

    val isOpen: Boolean get() = openSessions.isNotEmpty()

    val activeWarehouseId: String?
        get() = openSessions.firstOrNull()?.warehouseId
            ?: session?.warehouseId
            ?: selectedWarehouseId
            ?: warehouses.firstOrNull { !it.isRemote }?.id
            ?: warehouses.firstOrNull()?.id

    fun hasOpenCurrency(currency: co.zw.nissangtr.pos.domain.model.CurrencyCode): Boolean =
        openSessions.any { it.currency == currency }

    fun sessionById(id: String?): TillSession? =
        if (id != null) allSessions.firstOrNull { it.id == id } ?: session else openSessions.firstOrNull() ?: session

    /** Online selling is allowed: no till backend, still loading, or an open till. */
    val canSell: Boolean get() = !enforced || !loaded || isOpen
}

sealed interface TillIntent : PosSaleIntent {
    data object Refresh : TillIntent
    data class SelectWarehouse(val warehouseId: String) : TillIntent
    data class Open(val openingFloat: Money) : TillIntent
    data class OpenDual(val usdOpeningFloat: Money, val zigOpeningFloat: Money) : TillIntent
    data class ShowDialog(val dialog: TillDialog?, val sessionId: String? = null) : TillIntent
    data class CashIn(val amount: Money, val reason: ReasonCode, val notes: String?, val sessionId: String? = null) : TillIntent
    /** Cash leaving the drawer: asks for a manager first. */
    data class CashOut(val amount: Money, val reason: ReasonCode, val notes: String?, val sessionId: String? = null) : TillIntent
    data class Handover(val to: HandoverOperator, val sessionId: String? = null) : TillIntent
    data class Close(val counts: List<DenominationCount>, val varianceReason: ReasonCode?, val notes: String?, val sessionId: String? = null) : TillIntent
    data class ApproveVariance(val reason: ReasonCode, val sessionId: String? = null) : TillIntent
    data object DismissCloseResult : TillIntent
}

sealed interface TillEvent : PosSaleEvent {
    data class Loaded(val session: TillSession?, val enforced: Boolean) : TillEvent
    data class LoadedAll(val sessions: List<TillSession>, val enforced: Boolean, val warehouses: List<PosWarehouse> = emptyList()) : TillEvent
    data class Opened(val session: TillSession) : TillEvent
    data class OpenedAll(val sessions: List<TillSession>) : TillEvent
    data class HistoryLoaded(val sessions: List<TillSession>) : TillEvent
    data class ReasonsLoaded(val action: String, val reasons: List<ReasonCode>) : TillEvent
    data class OperatorsLoaded(val operators: List<HandoverOperator>) : TillEvent
    data object CashRecorded : TillEvent
    data class Closed(val result: TillCloseResult) : TillEvent
    data class Failed(val error: PosError) : TillEvent
}

sealed interface TillEffect : PosSaleEffect {
    data object Load : TillEffect
    data class Open(val openingFloat: Money) : TillEffect
    data class OpenAt(val warehouseId: String?, val openingFloat: Money) : TillEffect
    data class OpenDual(val warehouseId: String?, val usdOpeningFloat: Money, val zigOpeningFloat: Money) : TillEffect
    data object LoadHistory : TillEffect
    data class LoadReasons(val action: String) : TillEffect
    data object LoadOperators : TillEffect
    data class CashIn(val sessionId: String, val amount: Money, val reasonCode: String, val notes: String?) : TillEffect
    data class Close(val sessionId: String, val counts: List<DenominationCount>, val varianceReasonCode: String?, val notes: String?) : TillEffect
}

private fun PosState.withTill(transform: TillPanel.() -> TillPanel) = copy(till = till.transform())

private fun tillFailure(state: PosState, error: PosError) =
    Reduction(state.withTill { copy(busy = false) }.copy(feedback = PosFeedback.Failure(error)))

/** Selling is refused until a till is open; the operator is taken to the Till screen. */
internal fun tillRequired(state: PosState): Reduction = Reduction(
    state.copy(
        destination = PosDestination.Till,
        feedback = PosFeedback.Failure(PosError.BusinessRule("till_required", "")),
    ),
    listOf(TillEffect.Load, TillEffect.LoadHistory),
)

internal fun reduceTillIntent(state: PosState, intent: TillIntent): Reduction {
    if (!state.online && intent !is TillIntent.ShowDialog && intent != TillIntent.DismissCloseResult) {
        return offlineRefusal(state, "online_only")
    }
    val session = state.till.session
    return when (intent) {
        TillIntent.Refresh -> Reduction(state, listOf(TillEffect.Load, TillEffect.LoadHistory))

        is TillIntent.SelectWarehouse -> Reduction(
            state.withTill { copy(selectedWarehouseId = intent.warehouseId) },
            listOf(PosEffect.LoadPopular),
        )

        is TillIntent.Open -> when {
            state.till.busy || state.till.hasOpenCurrency(intent.openingFloat.currency) -> Reduction(state)
            intent.openingFloat.minor < 0 -> Reduction(state.copy(feedback = PosFeedback.Failure(PosError.Input("float", "amount"))))
            else -> {
                val wh = state.till.selectedWarehouseId
                val effect = if (wh != null) TillEffect.OpenAt(wh, intent.openingFloat) else TillEffect.Open(intent.openingFloat)
                Reduction(state.withTill { copy(busy = true) }.copy(feedback = null), listOf(effect))
            }
        }

        is TillIntent.OpenDual -> when {
            state.till.busy || state.till.isOpen -> Reduction(state)
            intent.usdOpeningFloat.minor < 0 || intent.zigOpeningFloat.minor < 0 ->
                Reduction(state.copy(feedback = PosFeedback.Failure(PosError.Input("float", "amount"))))
            else -> Reduction(
                state.withTill { copy(busy = true) }.copy(feedback = null),
                listOf(TillEffect.OpenDual(state.till.activeWarehouseId, intent.usdOpeningFloat, intent.zigOpeningFloat)),
            )
        }

        is TillIntent.ShowDialog -> {
            val effects = when (intent.dialog) {
                TillDialog.CashOut -> listOf(TillEffect.LoadReasons(ReasonAction.CASH_OUT))
                TillDialog.Handover -> listOf(TillEffect.LoadOperators)
                TillDialog.Close -> listOf(TillEffect.LoadReasons(ReasonAction.TILL_VARIANCE))
                else -> emptyList()
            }
            if (intent.dialog != null && !state.till.isOpen) Reduction(state)
            else Reduction(
                state.withTill {
                    copy(
                        dialog = intent.dialog,
                        activeDialogSessionId = if (intent.dialog == null) null else (intent.sessionId ?: openSessions.firstOrNull()?.id ?: session?.id),
                        needsVarianceReason = if (intent.dialog == null) false else needsVarianceReason,
                    )
                },
                effects,
            )
        }

        is TillIntent.CashIn -> {
            val target = state.till.sessionById(intent.sessionId ?: state.till.activeDialogSessionId)
            when {
                target == null || target.status != TillStatus.Open || state.till.busy -> Reduction(state)
                intent.amount.minor <= 0 -> Reduction(state.copy(feedback = PosFeedback.Failure(PosError.Input("amount", "positive"))))
                intent.reason.requiresNotes && intent.notes.isNullOrBlank() ->
                    Reduction(state.copy(feedback = PosFeedback.Failure(PosError.Input("notes", "required"))))
                else -> Reduction(
                    state.withTill { copy(busy = true) }.copy(feedback = null),
                    listOf(TillEffect.CashIn(target.id, intent.amount, intent.reason.code, intent.notes?.trim()?.ifBlank { null })),
                )
            }
        }

        is TillIntent.CashOut -> {
            val target = state.till.sessionById(intent.sessionId ?: state.till.activeDialogSessionId)
            when {
                target == null || target.status != TillStatus.Open -> Reduction(state)
                intent.amount.minor <= 0 -> Reduction(state.copy(feedback = PosFeedback.Failure(PosError.Input("amount", "positive"))))
                intent.reason.requiresNotes && intent.notes.isNullOrBlank() ->
                    Reduction(state.copy(feedback = PosFeedback.Failure(PosError.Input("notes", "required"))))
                else -> openApproval(
                    state.withTill { copy(dialog = null, activeDialogSessionId = null) },
                    ApprovalRequest.CashOut(
                        target.id,
                        CashMovementKind.forCashOutReason(intent.reason.code),
                        intent.amount,
                        intent.reason,
                        intent.notes?.trim()?.ifBlank { null },
                    ),
                )
            }
        }

        is TillIntent.Handover -> {
            val target = state.till.sessionById(intent.sessionId ?: state.till.activeDialogSessionId)
            if (target == null || target.status != TillStatus.Open) Reduction(state)
            else openApproval(
                state.withTill { copy(dialog = null, activeDialogSessionId = null) },
                ApprovalRequest.Handover(target.id, intent.to, drawerCount = state.till.openSessions.size.coerceAtLeast(1)),
            )
        }

        is TillIntent.Close -> {
            val target = state.till.sessionById(intent.sessionId ?: state.till.activeDialogSessionId)
            when {
                target == null || target.status != TillStatus.Open || state.till.busy -> Reduction(state)
                intent.counts.isEmpty() -> Reduction(state.copy(feedback = PosFeedback.Failure(PosError.Input("count", "required"))))
                intent.varianceReason?.requiresNotes == true && intent.notes.isNullOrBlank() ->
                    Reduction(state.copy(feedback = PosFeedback.Failure(PosError.Input("notes", "required"))))
                else -> Reduction(
                    state.withTill { copy(busy = true) }.copy(feedback = null),
                    listOf(
                        TillEffect.Close(
                            target.id,
                            // An empty drawer is still a count: send one zero line rather than nothing.
                            intent.counts.filter { it.quantity > 0 }.ifEmpty { intent.counts.take(1).map { it.copy(quantity = 0) } },
                            intent.varianceReason?.code,
                            intent.notes?.trim()?.ifBlank { null },
                        ),
                    ),
                )
            }
        }

        is TillIntent.ApproveVariance -> {
            val pending = state.till.allSessions.firstOrNull {
                (intent.sessionId == null || it.id == intent.sessionId) && it.status == TillStatus.VariancePending
            } ?: session?.takeIf { it.status == TillStatus.VariancePending }
            val variance = state.till.closeResult?.takeIf { pending == null || it.sessionId == pending.id }?.variance ?: pending?.variance
            if (pending == null || variance == null) Reduction(state)
            else openApproval(state, ApprovalRequest.TillVariance(pending.id, variance, intent.reason))
        }

        TillIntent.DismissCloseResult -> Reduction(state.withTill { copy(closeResult = null) })
    }
}

private fun pickPrimaryTill(list: List<TillSession>): TillSession? =
    list.firstOrNull { it.status == TillStatus.Open && it.currency == co.zw.nissangtr.pos.domain.model.CurrencyCode.USD }
        ?: list.firstOrNull { it.status == TillStatus.Open }
        ?: list.firstOrNull { it.status == TillStatus.VariancePending }
        ?: list.firstOrNull()

internal fun reduceTillEvent(state: PosState, event: TillEvent): Reduction = when (event) {
    is TillEvent.Loaded -> Reduction(
        state.withTill {
            val list = listOfNotNull(event.session)
            copy(enforced = event.enforced, loaded = true, session = event.session, sessions = list, busy = false)
        },
        // A pending variance needs its reason list for the manager approval.
        if (event.session?.status == TillStatus.VariancePending && state.till.reasons[ReasonAction.TILL_VARIANCE] == null) {
            listOf(TillEffect.LoadReasons(ReasonAction.TILL_VARIANCE))
        } else {
            emptyList()
        },
    )

    is TillEvent.LoadedAll -> {
        val primary = pickPrimaryTill(event.sessions)
        val defaultWh = event.warehouses.firstOrNull { !it.isRemote }?.id ?: event.warehouses.firstOrNull()?.id
        val keepWh = state.till.selectedWarehouseId?.takeIf { id -> event.warehouses.any { it.id == id } }
        val whList = event.warehouses.ifEmpty { state.till.warehouses }
        Reduction(
            state.withTill {
                copy(
                    enforced = event.enforced,
                    loaded = true,
                    session = primary,
                    sessions = event.sessions,
                    warehouses = whList,
                    selectedWarehouseId = primary?.warehouseId ?: keepWh ?: defaultWh ?: selectedWarehouseId,
                    busy = false,
                )
            },
            if (event.sessions.any { it.status == TillStatus.VariancePending } && state.till.reasons[ReasonAction.TILL_VARIANCE] == null) {
                listOf(TillEffect.LoadReasons(ReasonAction.TILL_VARIANCE))
            } else {
                emptyList()
            },
        )
    }

    is TillEvent.Opened -> {
        val merged = (state.till.allSessions.filter { it.id != event.session.id && it.status != TillStatus.Closed } + event.session)
        Reduction(
            state.withTill { copy(loaded = true, session = pickPrimaryTill(merged), sessions = merged, busy = false, closeResult = null) }
                .copy(feedback = PosFeedback.Notice(PosNotice.TillOpened)),
            listOf(TillEffect.LoadHistory),
        )
    }

    is TillEvent.OpenedAll -> Reduction(
        state.withTill { copy(loaded = true, session = pickPrimaryTill(event.sessions), sessions = event.sessions, busy = false, closeResult = null) }
            .copy(feedback = PosFeedback.Notice(PosNotice.TillOpened)),
        listOf(TillEffect.LoadHistory),
    )

    is TillEvent.HistoryLoaded -> Reduction(state.withTill { copy(history = event.sessions) })

    is TillEvent.ReasonsLoaded -> Reduction(state.withTill { copy(reasons = reasons + (event.action to event.reasons)) })

    is TillEvent.OperatorsLoaded -> Reduction(state.withTill { copy(operators = event.operators) })

    TillEvent.CashRecorded -> Reduction(
        state.withTill { copy(busy = false, dialog = null) }.copy(feedback = PosFeedback.Notice(PosNotice.CashRecorded)),
        listOf(TillEffect.Load),
    )

    is TillEvent.Closed -> Reduction(
        state.withTill { copy(busy = false, dialog = null, needsVarianceReason = false, closeResult = event.result) }
            .copy(feedback = PosFeedback.Notice(if (event.result.status == TillStatus.Closed) PosNotice.TillClosed else PosNotice.TillVariancePending)),
        listOf(TillEffect.Load, TillEffect.LoadHistory),
    )

    is TillEvent.Failed -> {
        val rule = (event.error as? PosError.BusinessRule)?.rule
        if (rule == "variance_reason_required") {
            // Not an error: the blind count is kept and the dialog asks why it is out.
            Reduction(
                state.withTill { copy(busy = false, needsVarianceReason = true) }.copy(feedback = null),
                if (state.till.reasons[ReasonAction.TILL_VARIANCE] == null) listOf(TillEffect.LoadReasons(ReasonAction.TILL_VARIANCE)) else emptyList(),
            )
        } else {
            tillFailure(state, event.error)
        }
    }
}

/** A till action a manager approved: re-read the till (and its history after a close). */
internal fun tillApproved(state: PosState, request: ApprovalRequest.TillAction): Reduction {
    val notice = when (request) {
        is ApprovalRequest.CashOut -> PosNotice.CashRecorded
        is ApprovalRequest.TillVariance -> PosNotice.TillClosed
        is ApprovalRequest.Handover -> PosNotice.TillHandedOver
    }
    return Reduction(
        state.copy(approval = null, approving = false, approvalReasons = null, approvalNeedsManager = true, feedback = PosFeedback.Notice(notice))
            .withTill { copy(closeResult = if (request is ApprovalRequest.TillVariance) null else closeResult) },
        listOf(TillEffect.Load, TillEffect.LoadHistory),
    )
}
