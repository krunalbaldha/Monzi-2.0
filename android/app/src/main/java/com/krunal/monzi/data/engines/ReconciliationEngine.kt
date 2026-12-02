package com.krunal.monzi.data.engines

import com.krunal.monzi.LocalFinanceDbHelper
import com.krunal.monzi.data.AccountBalanceAdjustmentEntity
import com.krunal.monzi.data.AccountBalanceSnapshotEntity
import com.krunal.monzi.data.AccountEntity
import com.krunal.monzi.data.TransactionEntity
import com.krunal.monzi.util.MoneyMath
import java.util.UUID
import kotlin.math.abs

data class ReconciledAccountSummary(
    val account: AccountEntity,
    val calculatedBalance: Double,
    val latestSnapshot: AccountBalanceSnapshotEntity?,
    val discrepancyAmount: Double,
    val reconciliationStatus: String,
    val creditLimit: Double? = null,
    val availableCredit: Double? = null,
    val utilizationPercent: Double = 0.0,
    val closingBalance: Double = calculatedBalance,
    val ledgerCompleteness: String = "COMPLETE",
    val rawSignedBalance: Double = calculatedBalance
)

object ReconciliationEngine {

    private val txComparator = compareBy<TransactionEntity>(
        { it.transactionDateMs },
        { it.createdAt },
        { it.localId }
    )

    fun reconcileAccountLedger(
        account: AccountEntity,
        transactions: List<TransactionEntity>,
        adjustments: List<AccountBalanceAdjustmentEntity>,
        snapshots: List<AccountBalanceSnapshotEntity>
    ): ReconciledAccountSummary {
        val openingDateMs = account.openingBalanceDateMs
        val accountTxns = transactions.filter {
            it.accountId == account.id &&
                it.transactionStatus != "FAILED" &&
                it.transactionStatus != "REVERSED" &&
                it.duplicateStatus != "EXACT_DUPLICATE" &&
                (openingDateMs == null || it.transactionDateMs >= openingDateMs)
        }.sortedWith(txComparator)
        val txById = accountTxns.associateBy { it.localId }

        val needsMapping = account.accountNumberMask.equals("XX0000", ignoreCase = true) ||
            account.mappingStatus == "NEEDS_ACCOUNT_MAPPING" ||
            account.accountStatus == "NEEDS_ACCOUNT_MAPPING"

        val approvedAdjSum = MoneyMath.sum(
            adjustments.filter { it.accountId == account.id && it.approved }.map { it.adjustmentAmount }
        )

        if (account.accountType == "CREDIT_CARD") {
            var netDelta = 0.0
            for (tx in accountTxns) {
                netDelta = if (tx.direction == "DEBIT") {
                    MoneyMath.add(netDelta, tx.amount)
                } else {
                    MoneyMath.subtract(netDelta, tx.amount)
                }
            }
            val rawSigned = MoneyMath.add(MoneyMath.add(account.openingBalance, netDelta), approvedAdjSum)
            val calculated = maxOf(0.0, rawSigned)
            val hasLedger = accountTxns.isNotEmpty() || account.openingBalance != 0.0 || approvedAdjSum != 0.0
            val closing = if (hasLedger) calculated else maxOf(0.0, MoneyMath.round2(account.currentBalance))

            var inferredLimit: Double? = null
            if (account.creditLimit != null && account.creditLimit > 0.0) {
                inferredLimit = account.creditLimit
            } else if (account.availableBalance != null && account.availableBalance >= 0.0) {
                val latestWithBal = accountTxns.lastOrNull { it.parsedAvailableBalance != null }
                val matchesLatest = accountTxns.isEmpty() ||
                    (latestWithBal != null &&
                        latestWithBal.localId == accountTxns.last().localId &&
                        abs((latestWithBal.parsedAvailableBalance ?: 0.0) - account.availableBalance) <= 1.0)
                if (matchesLatest) {
                    val cand = MoneyMath.add(account.availableBalance, closing)
                    if (cand > 0.0 && cand >= closing) inferredLimit = cand
                }
            }

            val availCredit = if (inferredLimit != null) {
                maxOf(0.0, MoneyMath.subtract(inferredLimit, rawSigned))
            } else account.availableBalance

            val utilization = if (inferredLimit != null && inferredLimit > 0.0) {
                MoneyMath.percentage(closing, inferredLimit)
            } else 0.0

            val ccStatus = if (needsMapping) "NEEDS_ACCOUNT_MAPPING" else account.reconciliationStatus
            return ReconciledAccountSummary(
                account = account.copy(
                    currentBalance = MoneyMath.round2(closing),
                    reconciliationStatus = ccStatus,
                    creditLimit = inferredLimit ?: account.creditLimit,
                    availableBalance = availCredit?.let { MoneyMath.round2(it) } ?: account.availableBalance,
                    ledgerCompleteness = if (needsMapping) "UNMAPPED" else "COMPLETE"
                ),
                calculatedBalance = MoneyMath.round2(calculated),
                latestSnapshot = null,
                discrepancyAmount = 0.0,
                reconciliationStatus = ccStatus,
                creditLimit = inferredLimit,
                availableCredit = availCredit?.let { MoneyMath.round2(it) },
                utilizationPercent = utilization,
                closingBalance = MoneyMath.round2(closing),
                ledgerCompleteness = if (needsMapping) "UNMAPPED" else "COMPLETE",
                rawSignedBalance = MoneyMath.round2(rawSigned)
            )
        }

        // Bank / Wallet / Loan / Investment / Cash accounts
        var balance = account.openingBalance
        for (tx in accountTxns) {
            balance = if (tx.direction == "CREDIT") {
                MoneyMath.add(balance, tx.amount)
            } else {
                MoneyMath.subtract(balance, tx.amount)
            }
        }
        val calculated = MoneyMath.round2(MoneyMath.add(balance, approvedAdjSum))

        val latestSnapshot = snapshots
            .filter { it.accountId == account.id }
            .maxWithOrNull(compareBy<AccountBalanceSnapshotEntity>({ it.snapshotAtMs }, { it.id }))

        val fallbackTxAnchor = if (latestSnapshot == null) {
            accountTxns.lastOrNull { it.parsedAvailableBalance != null }
        } else null

        val anchorMs = latestSnapshot?.snapshotAtMs ?: fallbackTxAnchor?.transactionDateMs
        val anchorBalance = latestSnapshot?.reportedBalance ?: fallbackTxAnchor?.parsedAvailableBalance
        val anchorTxId = latestSnapshot?.sourceTransactionId ?: fallbackTxAnchor?.localId
        val anchorTx = anchorTxId?.let { txById[it] }

        val closing: Double
        val discrepancy: Double
        val status: String
        val completeness: String

        if (anchorMs != null && anchorBalance != null) {
            val postAnchorTxns = accountTxns.filter { tx ->
                if (anchorTxId != null && tx.localId == anchorTxId) return@filter false
                when {
                    tx.transactionDateMs > anchorMs -> true
                    tx.transactionDateMs < anchorMs -> false
                    anchorTx != null -> txComparator.compare(tx, anchorTx) > 0
                    else -> tx.createdAt > anchorMs
                }
            }
            var running: Double = anchorBalance
            for (tx in postAnchorTxns) {
                running = if (tx.direction == "CREDIT") {
                    MoneyMath.add(running, tx.amount)
                } else {
                    MoneyMath.subtract(running, tx.amount)
                }
            }
            closing = MoneyMath.round2(running)
            discrepancy = MoneyMath.subtract(closing, calculated)
            val hasDisc = abs(discrepancy) > 1.0
            completeness = when {
                needsMapping -> "UNMAPPED"
                hasDisc -> "INCOMPLETE_HISTORY"
                else -> "COMPLETE"
            }
            status = when {
                needsMapping -> "NEEDS_ACCOUNT_MAPPING"
                hasDisc -> "DISCREPANCY_DETECTED"
                else -> "RECONCILED"
            }
        } else {
            closing = if (accountTxns.isEmpty() && account.openingBalance == 0.0 && approvedAdjSum == 0.0 && account.currentBalance != 0.0) {
                MoneyMath.round2(account.currentBalance)
            } else {
                calculated
            }
            discrepancy = 0.0
            completeness = if (needsMapping) "UNMAPPED" else "COMPLETE"
            status = if (needsMapping) "NEEDS_ACCOUNT_MAPPING" else "CALCULATED_ONLY"
        }

        return ReconciledAccountSummary(
            account = account.copy(
                currentBalance = closing,
                reconciliationStatus = status,
                availableBalance = closing,
                ledgerCompleteness = completeness
            ),
            calculatedBalance = calculated,
            latestSnapshot = latestSnapshot,
            discrepancyAmount = discrepancy,
            reconciliationStatus = status,
            creditLimit = account.creditLimit,
            availableCredit = null,
            utilizationPercent = 0.0,
            closingBalance = closing,
            ledgerCompleteness = completeness,
            rawSignedBalance = closing
        )
    }

    fun recordSnapshotAndReconcile(
        db: LocalFinanceDbHelper,
        account: AccountEntity,
        txn: TransactionEntity,
        userId: String
    ) {
        val reported = txn.parsedAvailableBalance ?: return
        val allTxns = db.getAllTransactions(5000)
        val allAdjustments = db.getAllAdjustments()
        val snapshots = db.getSnapshotsForAccount(account.id)
        val summary = reconcileAccountLedger(account, allTxns, allAdjustments, snapshots)

        if (account.accountType == "CREDIT_CARD") {
            // For credit cards, SMS available balance is usually available credit limit
            val inferredLimit = account.creditLimit
            val nextAvail = MoneyMath.round2(reported)
            db.upsertAccountLocal(
                account.copy(
                    availableBalance = nextAvail,
                    creditLimit = inferredLimit ?: MoneyMath.add(nextAvail, summary.calculatedBalance),
                    updatedAtMs = System.currentTimeMillis()
                )
            )
            return
        }

        val discrepancy = MoneyMath.subtract(reported, summary.calculatedBalance)
        val snapshot = AccountBalanceSnapshotEntity(
            id = UUID.randomUUID().toString(),
            userId = userId,
            accountId = account.id,
            reportedBalance = MoneyMath.round2(reported),
            calculatedBalanceAtSnapshot = summary.calculatedBalance,
            discrepancyAmount = discrepancy,
            sourceTransactionId = txn.localId,
            snapshotAtMs = txn.transactionDateMs
        )
        db.insertSnapshot(snapshot)

        val status = if (abs(discrepancy) > 0.01) "DISCREPANCY_DETECTED" else "RECONCILED"
        db.upsertAccountLocal(
            account.copy(
                currentBalance = MoneyMath.round2(reported),
                availableBalance = MoneyMath.round2(reported),
                balanceSource = "BANK_REPORTED",
                reconciliationStatus = status,
                updatedAtMs = System.currentTimeMillis()
            )
        )
    }

    /**
     * Re-evaluates ledger calculations for all accounts without creating duplicate snapshots.
     */
    fun recalculateAllAccountBalances(db: LocalFinanceDbHelper) {
        val accounts = db.getAccounts()
        val allTxns = db.getAllTransactions(5000)
        val allAdjustments = db.getAllAdjustments()
        val snapshots = db.getAllSnapshots()

        for (acc in accounts) {
            val summary = reconcileAccountLedger(acc, allTxns, allAdjustments, snapshots)
            val updated = acc.copy(
                currentBalance = summary.closingBalance,
                reconciliationStatus = summary.reconciliationStatus,
                ledgerCompleteness = summary.ledgerCompleteness,
                balanceSource = if (summary.latestSnapshot != null && acc.accountType != "CREDIT_CARD") "BANK_REPORTED" else acc.balanceSource,
                availableBalance = summary.availableCredit ?: if (acc.accountType != "CREDIT_CARD") summary.closingBalance else acc.availableBalance,
                creditLimit = summary.creditLimit ?: acc.creditLimit,
                updatedAtMs = System.currentTimeMillis()
            )
            db.upsertAccountLocal(updated)
        }
    }
}
