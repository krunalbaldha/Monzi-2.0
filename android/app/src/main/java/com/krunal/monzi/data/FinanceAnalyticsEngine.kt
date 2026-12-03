package com.krunal.monzi.data

import com.krunal.monzi.data.engines.DuplicateDetector
import com.krunal.monzi.data.engines.ReconciliationEngine
import com.krunal.monzi.util.IstTime
import com.krunal.monzi.util.MoneyMath
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import kotlin.math.abs
import kotlin.math.roundToInt

enum class AnalyticsPeriod(val label: String) {
    THIS_MONTH("1 Month"),
    PREVIOUS_MONTH("Prev Month"),
    THREE_MONTHS("3 Months"),
    SIX_MONTHS("6 Months"),
    ONE_YEAR("1 Year"),
    CURRENT_YEAR("This Year"),
    FINANCIAL_YEAR("FY"),
    TODAY("Today"),
    YESTERDAY("Yesterday"),
    THIS_WEEK("This Week"),
    CUSTOM("Custom")
}

data class MonthlyCashFlowPoint(
    val monthKey: String,
    val label: String,
    val income: Double,
    val expense: Double
)

data class DailyTrendPoint(
    val dateKey: String,
    val label: String,
    val income: Double,
    val expense: Double
)

data class CategoryBreakdownItem(
    val name: String,
    val amount: Double,
    val percentage: Double,
    val colorHex: String,
    val count: Int
)

data class MerchantRankItem(
    val merchant: String,
    val amount: Double,
    val count: Int
)

data class BankSummaryItem(
    val bankName: String,
    val accountCount: Int,
    val balance: Double,
    val totalCredit: Double,
    val totalDebit: Double,
    val txCount: Int
)

data class TodaySummary(
    val income: Double,
    val expenses: Double,
    val net: Double,
    val transactionCount: Int,
    val topCategory: String?,
    val yesterdayExpenses: Double,
    val expenseDeltaPct: Double?
)

data class DashboardStats(
    val totalBalance: Double,
    val totalAssets: Double,
    val creditOutstanding: Double,
    val netWorth: Double,
    val monthlyIncome: Double,
    val monthlyExpense: Double,
    val netSavings: Double,
    val savingsRate: Double,
    val refundsTotal: Double,
    val cashbackTotal: Double,
    val today: TodaySummary,
    val cashFlow6Months: List<MonthlyCashFlowPoint>,
    val dailyTrend14Days: List<DailyTrendPoint>,
    val categoryBreakdown: List<CategoryBreakdownItem>,
    val bankSummary: List<BankSummaryItem>,
    val balanceSparkline: List<Double> = emptyList(),
    val balanceChangePct: Double? = null,
    val monthlyIncomeChangePct: Double? = null,
    val monthlyExpenseChangePct: Double? = null,
    val totalLiabilities: Double = creditOutstanding,
    val investmentsTotal: Double = 0.0,
    val loanCreditsTotal: Double = 0.0,
    val loanRepaymentsTotal: Double = 0.0,
    val cashWithdrawalsTotal: Double = 0.0,
    val cashDepositsTotal: Double = 0.0,
    val unmatchedCcPaymentsTotal: Double = 0.0,
    val unmatchedRefundsTotal: Double = 0.0,
    val openingDebtSettledTotal: Double = 0.0,
    val monthlyIncomeComparisonStatus: String = "NO_BASELINE",
    val monthlyExpenseComparisonStatus: String = "NO_BASELINE"
)

data class PeriodAnalytics(
    val period: AnalyticsPeriod,
    val subtitle: String,
    val prevLabel: String,
    val totalIncome: Double,
    val totalExpense: Double,
    val netSavings: Double,
    val savingsRate: Double,
    val avgDailySpend: Double,
    val refundsTotal: Double,
    val cashbackTotal: Double,
    val validTxCount: Int,
    val incomeChangePct: Double?,
    val expenseChangePct: Double?,
    val highestExpense: TransactionEntity?,
    val categoryBreakdown: List<CategoryBreakdownItem>,
    val topMerchants: List<MerchantRankItem>,
    val bankSummary: List<BankSummaryItem>,
    val insights: List<String>,
    val activityTrend: List<DailyTrendPoint> = emptyList(),
    val unmatchedCcPaymentsTotal: Double = 0.0,
    val investmentsTotal: Double = 0.0,
    val loanCreditsTotal: Double = 0.0,
    val loanRepaymentsTotal: Double = 0.0,
    val cashWithdrawalsTotal: Double = 0.0,
    val cashDepositsTotal: Double = 0.0,
    val unmatchedRefundsTotal: Double = 0.0,
    val openingDebtSettledTotal: Double = 0.0,
    val incomeComparisonStatus: String = "NO_BASELINE",
    val expenseComparisonStatus: String = "NO_BASELINE"
)

data class CcPaymentAllocation(
    val targetCardId: String?,
    val openingDebtSettled: Double,
    val currentSpendCovered: Double,
    val unmatchedAmount: Double,
    val skipDuplicateCreditLeg: Boolean
)

data class MatchedRefundDetail(
    val refundTxId: String,
    val originalTxId: String?,
    val originalCategoryName: String?,
    val matchedAmount: Double,
    val isUnmatched: Boolean,
    val isReversal: Boolean
)

object FinanceAnalyticsEngine {

    private val istZone: TimeZone = TimeZone.getTimeZone("Asia/Kolkata")
    private val txComparator = compareBy<TransactionEntity>(
        { it.transactionDateMs },
        { it.createdAt },
        { it.localId }
    )
    private val maskExtractRx = Regex("(?:xx|\\*{2,4}|card(?:\\s*ending|\\s*no\\.?)?\\s*)([0-9]{4})", RegexOption.IGNORE_CASE)
    private val transferEvidenceRx = Regex(
        "\\b(self|own\\s*a/?c|own\\s*account|internal\\s*transfer|linked\\s*account|trf\\s*to\\s*self|between\\s*your\\s*accounts|cred\\.?club|cred\\s*pay|cc\\s*bill|cc\\s*payment|credit\\s*card\\s*bill|credit\\s*card\\s*payment|card\\s*payment|card\\s*bill)\\b",
        RegexOption.IGNORE_CASE
    )
    private val externalNonTransferRx = Regex(
        "\\b(salary|payroll|freelance|client|landlord|rent|lease|swiggy|zomato|amazon|flipkart|uber|ola|bigbasket|blinkit|zepto|netflix|spotify|airtel|jio|bescom|hospital|pharmacy|apollo|school|college|tuition|tax|gst|dividend)\\b",
        RegexOption.IGNORE_CASE
    )

    private fun normalizeMaskLast4(raw: String?): String {
        if (raw.isNullOrBlank()) return ""
        val clean = raw.replace(Regex("[^a-zA-Z0-9]"), "").uppercase(Locale.US)
        return if (clean.length >= 4) clean.takeLast(4) else clean
    }

    private fun hasTransferEvidence(tx: TransactionEntity): Boolean {
        if (tx.isSelfTransfer || tx.transactionType == "TRANSFER" || tx.transactionType == "CC_BILL_PAYMENT") return true
        val txt = "${tx.merchant.orEmpty()} ${tx.notes.orEmpty()} ${tx.categoryName.orEmpty()}"
        return transferEvidenceRx.containsMatchIn(txt)
    }

    /**
     * Strict two-leg internal transfer & CC payment pairing matching Web matchingEngine.ts.
     */
    private fun pairTransferPartners(
        sortedValidTxns: List<TransactionEntity>,
        accountMap: Map<String, AccountEntity>
    ): Map<String, TransactionEntity> {
        val partnerById = HashMap<String, TransactionEntity>()
        val paired = HashSet<String>()
        val windowMs = 24L * 60L * 60L * 1000L
        val tightWindowMs = 30L * 60L * 1000L
        val byId = sortedValidTxns.associateBy { it.localId }

        for (tx in sortedValidTxns) {
            if (tx.linkedTransactionId.isNullOrBlank() || tx.transferStatus == "NOT_A_TRANSFER" || isRefund(tx)) continue
            val p = byId[tx.linkedTransactionId] ?: continue
            if (p.transferStatus == "NOT_A_TRANSFER" || isRefund(p)) continue
            if (!tx.accountId.isNullOrBlank() && !p.accountId.isNullOrBlank() && tx.accountId != p.accountId && tx.direction != p.direction) {
                paired.add(tx.localId)
                paired.add(p.localId)
                partnerById[tx.localId] = p
                partnerById[p.localId] = tx
            }
        }

        for (i in sortedValidTxns.indices) {
            val a = sortedValidTxns[i]
            if (a.localId in paired || a.accountId.isNullOrBlank() || a.transferStatus == "NOT_A_TRANSFER") continue
            if (isRefund(a) || isNonConsumptionFlow(a) || isCashback(a)) continue

            val refA = a.referenceId?.trim()?.uppercase(Locale.US).orEmpty()
            val accA = accountMap[a.accountId]
            var bestPartner: TransactionEntity? = null
            var bestScore = -1
            var bestDiff = Long.MAX_VALUE

            for (j in (i + 1) until sortedValidTxns.size) {
                val b = sortedValidTxns[j]
                if (b.localId in paired || b.accountId.isNullOrBlank() || b.accountId == a.accountId || b.transferStatus == "NOT_A_TRANSFER") continue
                if (isRefund(b) || isNonConsumptionFlow(b) || isCashback(b)) continue

                val diff = abs(b.transactionDateMs - a.transactionDateMs)
                if (b.transactionDateMs - a.transactionDateMs > windowMs) break
                if (diff > windowMs || a.direction == b.direction || MoneyMath.absDiff(a.amount, b.amount) > 0.01) continue

                val refB = b.referenceId?.trim()?.uppercase(Locale.US).orEmpty()
                if (refA.length >= 6 && refB.length >= 6 && refA != refB) continue

                val accB = accountMap[b.accountId]
                val involvesCc = accA?.accountType == "CREDIT_CARD" || accB?.accountType == "CREDIT_CARD"
                val refsMatch = refA.length >= 6 && refB.length >= 6 && refA == refB
                val evA = hasTransferEvidence(a)
                val evB = hasTransferEvidence(b)

                val tightOk = !involvesCc && diff <= tightWindowMs &&
                    !externalNonTransferRx.containsMatchIn("${a.merchant.orEmpty()} ${a.notes.orEmpty()} ${a.categoryName.orEmpty()}") &&
                    !externalNonTransferRx.containsMatchIn("${b.merchant.orEmpty()} ${b.notes.orEmpty()} ${b.categoryName.orEmpty()}") &&
                    run {
                        val mA = (a.merchant ?: "").trim().lowercase(Locale.US)
                        val mB = (b.merchant ?: "").trim().lowercase(Locale.US)
                        val genA = mA.isEmpty() || mA == "merchant" || mA.contains("bank transaction")
                        val genB = mB.isEmpty() || mB == "merchant" || mB.contains("bank transaction")
                        genA || genB || mA == mB
                    }

                val ccOk = involvesCc &&
                    ((accA?.accountType == "CREDIT_CARD" && a.direction == "CREDIT" && (evA || evB)) ||
                        (accB?.accountType == "CREDIT_CARD" && b.direction == "CREDIT" && (evA || evB)))

                if (!refsMatch && !ccOk && !(evA || evB) && !tightOk) continue

                val score = (if (refsMatch) 10 else 0) + (if (evA && evB) 4 else if (evA || evB) 2 else 0)
                if (score > bestScore || (score == bestScore && diff < bestDiff)) {
                    bestScore = score
                    bestDiff = diff
                    bestPartner = b
                }
            }

            if (bestPartner != null) {
                paired.add(a.localId)
                paired.add(bestPartner.localId)
                partnerById[a.localId] = bestPartner
                partnerById[bestPartner.localId] = a
            }
        }
        return partnerById
    }

    /**
     * Strict cumulative refund matcher matching Web matchingEngine.ts.
     */
    private fun matchRefundsStrict(
        sortedValidTxns: List<TransactionEntity>
    ): Map<String, MatchedRefundDetail> {
        val result = HashMap<String, MatchedRefundDetail>()
        val remaining = HashMap<String, Double>()
        val byId = sortedValidTxns.associateBy { it.localId }
        val windowMs = 90L * 86_400_000L

        for (tx in sortedValidTxns) {
            if (tx.direction == "DEBIT" && !isExcludedFromTotals(tx)) {
                remaining[tx.localId] = tx.amount
            }
        }

        for (tx in sortedValidTxns) {
            if (!isRefund(tx)) continue
            val isRev = tx.transactionType == "REVERSAL"
            val linked = tx.linkedTransactionId?.let { byId[it] }
            if (linked != null) {
                val avail = remaining[linked.localId] ?: 0.0
                if (avail + 0.01 >= tx.amount) {
                    remaining[linked.localId] = maxOf(0.0, MoneyMath.subtract(avail, tx.amount))
                    result[tx.localId] = MatchedRefundDetail(tx.localId, linked.localId, linked.categoryName, tx.amount, false, isRev)
                } else {
                    result[tx.localId] = MatchedRefundDetail(tx.localId, null, null, 0.0, true, isRev)
                }
                continue
            }

            val refM = (tx.merchant ?: "").lowercase(Locale.US).replace(Regex("[^a-z0-9]"), "")
            val txRef = tx.referenceId?.trim()?.uppercase(Locale.US).orEmpty()
            var bestOrig: TransactionEntity? = null
            var bestScore = -1
            var bestDiff = Long.MAX_VALUE

            for (orig in sortedValidTxns) {
                if (orig.localId == tx.localId) break
                val avail = remaining[orig.localId] ?: continue
                if (avail + 0.01 < tx.amount) continue
                val diff = tx.transactionDateMs - orig.transactionDateMs
                if (diff < 0L || diff > windowMs) continue

                val origRef = orig.referenceId?.trim()?.uppercase(Locale.US).orEmpty()
                val sameRef = txRef.length >= 6 && origRef.length >= 6 && txRef == origRef
                val origM = (orig.merchant ?: "").lowercase(Locale.US).replace(Regex("[^a-z0-9]"), "")
                val sim = if (refM.isNotEmpty() && origM.isNotEmpty()) DuplicateDetector.merchantSimilarity(refM, origM) else 0.0
                if (!sameRef && sim < 0.5) continue

                val sameAcc = !tx.accountId.isNullOrBlank() && tx.accountId == orig.accountId
                val exactAmt = MoneyMath.absDiff(orig.amount, tx.amount) <= 0.01
                val score = (if (sameRef) 10 else 0) +
                    (if (sim >= 0.8) 6 else if (sim >= 0.5) 4 else 0) +
                    (if (sameAcc) 3 else 0) +
                    (if (exactAmt) 2 else 1)

                if (score >= 6 && (score > bestScore || (score == bestScore && diff < bestDiff))) {
                    bestScore = score
                    bestDiff = diff
                    bestOrig = orig
                }
            }

            if (bestOrig != null) {
                val avail = remaining[bestOrig.localId] ?: 0.0
                remaining[bestOrig.localId] = maxOf(0.0, MoneyMath.subtract(avail, tx.amount))
                result[tx.localId] = MatchedRefundDetail(tx.localId, bestOrig.localId, bestOrig.categoryName, tx.amount, false, isRev)
            } else {
                result[tx.localId] = MatchedRefundDetail(tx.localId, null, tx.categoryName, 0.0, true, isRev)
            }
        }
        return result
    }

    /**
     * Strict INDEPENDENT per-card pools (no globalPool cross-card consumption!).
     * Separates historical opening debt settlement vs current-period spend vs unmatched payments.
     */
    fun computeCcPaymentAllocations(
        accounts: List<AccountEntity>,
        transactions: List<TransactionEntity>,
        partnerById: Map<String, TransactionEntity>? = null
    ): Map<String, CcPaymentAllocation> {
        val accountMap = accounts.associateBy { it.id }
        val ccAccounts = accounts.filter { it.accountType == "CREDIT_CARD" }
        val sorted = transactions
            .filter {
                it.transactionStatus != "FAILED" &&
                    it.transactionStatus != "REVERSED" &&
                    it.duplicateStatus != "EXACT_DUPLICATE"
            }
            .sortedWith(txComparator)
        val pairs = partnerById ?: pairTransferPartners(sorted, accountMap)

        val openingPool = HashMap<String, Double>()
        val currentPool = HashMap<String, Double>()
        for (cc in ccAccounts) {
            openingPool[cc.id] = maxOf(0.0, cc.openingBalance)
            currentPool[cc.id] = 0.0
        }

        fun resolveTargetCardId(tx: TransactionEntity): String? {
            val acc = tx.accountId?.let { accountMap[it] }
            if (acc?.accountType == "CREDIT_CARD") return acc.id

            val partner = pairs[tx.localId]
            val pAcc = partner?.accountId?.let { accountMap[it] }
            if (pAcc?.accountType == "CREDIT_CARD") return pAcc.id

            val explicitMask = normalizeMaskLast4(tx.targetCardMask).ifEmpty {
                val m = maskExtractRx.find("${tx.merchant.orEmpty()} ${tx.notes.orEmpty()}")
                m?.groupValues?.getOrNull(1) ?: ""
            }
            if (explicitMask.length == 4 && explicitMask != "0000") {
                val matches = ccAccounts.filter { normalizeMaskLast4(it.accountNumberMask) == explicitMask }
                if (matches.size == 1) return matches[0].id
            }

            if (acc != null) {
                val sameBank = ccAccounts.filter { it.bankName.equals(acc.bankName, ignoreCase = true) }
                if (sameBank.size == 1) return sameBank[0].id
            }
            if (ccAccounts.size == 1) return ccAccounts[0].id
            return null
        }

        val allocations = HashMap<String, CcPaymentAllocation>()

        for (tx in sorted) {
            val acc = tx.accountId?.let { accountMap[it] }
            if (isRefund(tx)) {
                if (acc?.accountType == "CREDIT_CARD") {
                    val cur = currentPool[acc.id] ?: 0.0
                    val deductCur = minOf(cur, tx.amount)
                    currentPool[acc.id] = MoneyMath.subtract(cur, deductCur)
                    val rem = MoneyMath.subtract(tx.amount, deductCur)
                    if (rem > 0.0) {
                        val op = openingPool[acc.id] ?: 0.0
                        openingPool[acc.id] = maxOf(0.0, MoneyMath.subtract(op, rem))
                    }
                }
                continue
            }

            val partner = pairs[tx.localId]
            val partnerIsCc = partner?.accountId?.let { accountMap[it]?.accountType == "CREDIT_CARD" } == true
            val isCcPay = tx.transactionType == "CC_BILL_PAYMENT" ||
                (partner != null && (acc?.accountType == "CREDIT_CARD" || partnerIsCc))

            if (isCcPay) {
                if (tx.direction == "CREDIT" && acc?.accountType == "CREDIT_CARD" && partner != null) {
                    allocations[tx.localId] = CcPaymentAllocation(acc.id, 0.0, 0.0, 0.0, skipDuplicateCreditLeg = true)
                    continue
                }
                val targetCardId = resolveTargetCardId(tx)
                var opSettled = 0.0
                var covered = 0.0
                var uncovered = tx.amount

                if (targetCardId != null) {
                    val availOp = openingPool[targetCardId] ?: 0.0
                    val availCur = currentPool[targetCardId] ?: 0.0
                    if (tx.settlementTarget == "CURRENT_SPEND") {
                        covered = minOf(tx.amount, availCur)
                        currentPool[targetCardId] = MoneyMath.subtract(availCur, covered)
                        val rem = MoneyMath.subtract(tx.amount, covered)
                        opSettled = minOf(rem, availOp)
                        openingPool[targetCardId] = MoneyMath.subtract(availOp, opSettled)
                        uncovered = maxOf(0.0, MoneyMath.subtract(rem, opSettled))
                    } else {
                        opSettled = minOf(tx.amount, availOp)
                        openingPool[targetCardId] = MoneyMath.subtract(availOp, opSettled)
                        val rem = MoneyMath.subtract(tx.amount, opSettled)
                        covered = minOf(rem, availCur)
                        currentPool[targetCardId] = MoneyMath.subtract(availCur, covered)
                        uncovered = maxOf(0.0, MoneyMath.subtract(rem, covered))
                    }
                }

                allocations[tx.localId] = CcPaymentAllocation(targetCardId, opSettled, covered, uncovered, skipDuplicateCreditLeg = false)
                continue
            }

            if (!isExcludedFromTotals(tx) && tx.direction == "DEBIT" &&
                (acc?.accountType == "CREDIT_CARD" || tx.transactionType == "CC_PURCHASE")
            ) {
                if (acc != null) {
                    currentPool[acc.id] = MoneyMath.add(currentPool[acc.id] ?: 0.0, tx.amount)
                }
            }
        }
        return allocations
    }

    fun computeTrackedCcUncoveredBillPayments(
        accounts: List<AccountEntity>,
        transactions: List<TransactionEntity>
    ): Map<String, Double> {
        return computeCcPaymentAllocations(accounts, transactions)
            .mapValues { it.value.unmatchedAmount }
    }

    private fun resolveEffectiveTransactionType(tx: TransactionEntity): String {
        if (tx.transactionType != "OTHER") return tx.transactionType
        val cat = tx.categoryName?.trim().orEmpty()
        return when {
            tx.direction == "DEBIT" && cat.equals("Investments", ignoreCase = true) -> "INVESTMENT"
            tx.direction == "DEBIT" && cat.equals("Loans & EMI", ignoreCase = true) -> "LOAN_REPAYMENT"
            tx.direction == "CREDIT" && cat.equals("Loan Disbursement", ignoreCase = true) -> "LOAN_DISBURSAL"
            else -> tx.transactionType
        }
    }

    private fun isNonConsumptionFlow(tx: TransactionEntity): Boolean {
        return resolveEffectiveTransactionType(tx) in listOf(
            "LOAN_DISBURSAL",
            "LOAN_REPAYMENT",
            "INVESTMENT",
            "ATM_WITHDRAWAL",
            "CASH_WITHDRAWAL",
            "CASH_DEPOSIT"
        )
    }

    fun isExcludedFromTotals(tx: TransactionEntity): Boolean {
        return tx.isExcludedFromTotals ||
            tx.isSelfTransfer ||
            tx.duplicateStatus == "EXACT_DUPLICATE" ||
            tx.transactionType == "TRANSFER" ||
            tx.transactionType == "CC_BILL_PAYMENT" ||
            tx.transactionType == "REFUND" ||
            tx.transactionType == "REVERSAL" ||
            tx.transactionType == "UNMATCHED_REFUND" ||
            tx.transactionType == "CASHBACK" ||
            isNonConsumptionFlow(tx) ||
            tx.transactionStatus == "FAILED" ||
            tx.transactionStatus == "REVERSED"
    }

    fun isRefund(tx: TransactionEntity): Boolean {
        return (tx.isRefund || tx.transactionType == "REFUND" || tx.transactionType == "REVERSAL" ||
            tx.transactionType == "UNMATCHED_REFUND" || tx.transactionSource == "REFUND_REVERSAL") &&
            tx.transactionStatus != "FAILED" &&
            tx.transactionStatus != "REVERSED" &&
            tx.duplicateStatus != "EXACT_DUPLICATE"
    }

    fun isCashback(tx: TransactionEntity): Boolean {
        if (tx.direction != "CREDIT" || isRefund(tx)) return false
        if (tx.transactionType == "CASHBACK") return true
        val cat = (tx.categoryName ?: "").lowercase(Locale.US)
        val merch = (tx.merchant ?: "").lowercase(Locale.US)
        return cat == "cashback" || merch.contains("cashback")
    }

    fun toIstDateKey(millis: Long): String = IstTime.toDateKey(millis)

    fun startOfIstDay(year: Int, month1Based: Int, day: Int): Long {
        val cal = Calendar.getInstance(istZone, Locale.US)
        cal.set(year, month1Based - 1, day, 0, 0, 0)
        cal.set(Calendar.MILLISECOND, 0)
        return cal.timeInMillis
    }

    fun endOfIstDay(year: Int, month1Based: Int, day: Int): Long {
        val cal = Calendar.getInstance(istZone, Locale.US)
        cal.set(year, month1Based - 1, day, 23, 59, 59)
        cal.set(Calendar.MILLISECOND, 999)
        return cal.timeInMillis
    }

    private fun computeComparison(current: Double, previous: Double): Pair<Double?, String> {
        return if (previous > 0.0) {
            MoneyMath.round2(((current - previous) / previous) * 100.0) to "PERCENT"
        } else {
            null to if (current > 0.0) "NEW" else "NO_BASELINE"
        }
    }

    private fun computeUnifiedBalances(
        accounts: List<AccountEntity>,
        transactions: List<TransactionEntity>,
        snapshots: List<AccountBalanceSnapshotEntity>,
        adjustments: List<AccountBalanceAdjustmentEntity>
    ): Triple<Double, Double, Double> {
        var totalAssets = 0.0
        var totalLiabilities = 0.0
        var creditOutstanding = 0.0

        for (acc in accounts) {
            val reconciled = ReconciliationEngine.reconcileAccountLedger(acc, transactions, adjustments, snapshots)
            val closing = reconciled.closingBalance
            val rawSigned = reconciled.rawSignedBalance

            when (acc.accountType) {
                "CREDIT_CARD" -> {
                    if (rawSigned >= 0.0) {
                        totalLiabilities = MoneyMath.add(totalLiabilities, closing)
                        creditOutstanding = MoneyMath.add(creditOutstanding, closing)
                    } else {
                        totalAssets = MoneyMath.add(totalAssets, abs(rawSigned))
                    }
                }
                "LOAN" -> {
                    totalLiabilities = MoneyMath.add(totalLiabilities, abs(closing))
                }
                else -> {
                    if (closing >= 0.0) {
                        totalAssets = MoneyMath.add(totalAssets, closing)
                    } else {
                        // Bank overdraft counts as liability (Audit #35)
                        totalLiabilities = MoneyMath.add(totalLiabilities, abs(closing))
                    }
                }
            }
        }
        return Triple(MoneyMath.round2(totalAssets), MoneyMath.round2(totalLiabilities), MoneyMath.round2(creditOutstanding))
    }

    fun computeDashboardStats(
        accounts: List<AccountEntity>,
        transactions: List<TransactionEntity>,
        nowMs: Long = System.currentTimeMillis(),
        snapshots: List<AccountBalanceSnapshotEntity> = emptyList(),
        adjustments: List<AccountBalanceAdjustmentEntity> = emptyList()
    ): DashboardStats {
        val (totalAssets, totalLiabilities, creditOutstanding) = computeUnifiedBalances(accounts, transactions, snapshots, adjustments)
        val totalBalance = totalAssets
        val netWorth = MoneyMath.subtract(totalAssets, totalLiabilities)

        val accountMap = accounts.associateBy { it.id }
        val sortedValid = transactions
            .filter { it.transactionStatus != "FAILED" && it.transactionStatus != "REVERSED" && it.duplicateStatus != "EXACT_DUPLICATE" }
            .sortedWith(txComparator)
        val transferPairs = pairTransferPartners(sortedValid, accountMap)
        val refundMatches = matchRefundsStrict(sortedValid)
        val ccAllocations = computeCcPaymentAllocations(accounts, sortedValid, transferPairs)

        val todayKey = toIstDateKey(nowMs)
        val yesterdayKey = toIstDateKey(nowMs - 86_400_000L)
        val currentMonthKey = todayKey.substring(0, 7)

        val dailyMap = LinkedHashMap<String, DailyTrendPoint>()
        val dayFmt = SimpleDateFormat("d MMM", Locale.US).apply { timeZone = istZone }
        for (i in 13 downTo 0) {
            val ms = nowMs - i * 86_400_000L
            val k = toIstDateKey(ms)
            dailyMap[k] = DailyTrendPoint(k, dayFmt.format(Date(ms)), 0.0, 0.0)
        }

        val monthMap = LinkedHashMap<String, MonthlyCashFlowPoint>()
        val monthFmt = SimpleDateFormat("MMM", Locale.US).apply { timeZone = istZone }
        val monthKeyFmt = SimpleDateFormat("yyyy-MM", Locale.US).apply { timeZone = istZone }
        for (i in 5 downTo 0) {
            val mc = Calendar.getInstance(istZone, Locale.US).apply {
                timeInMillis = nowMs
                set(Calendar.DAY_OF_MONTH, 1)
                add(Calendar.MONTH, -i)
            }
            val mk = monthKeyFmt.format(mc.time)
            monthMap[mk] = MonthlyCashFlowPoint(mk, monthFmt.format(mc.time), 0.0, 0.0)
        }

        var monthlyIncome = 0.0
        var monthlyGrossExpense = 0.0
        var refundsTotal = 0.0
        var unmatchedRefundsTotal = 0.0
        var cashbackTotal = 0.0
        var investmentsTotal = 0.0
        var loanCreditsTotal = 0.0
        var loanRepaymentsTotal = 0.0
        var cashWithdrawalsTotal = 0.0
        var cashDepositsTotal = 0.0
        var unmatchedCcTotal = 0.0
        var openingDebtSettledTotal = 0.0

        var todayIncome = 0.0
        var todayExpenses = 0.0
        var todayTxCount = 0
        var yesterdayExpenses = 0.0
        val todayCategoryTotals = LinkedHashMap<String, Double>()
        val monthlyCatTotals = LinkedHashMap<String, Triple<Double, String, Int>>()
        val monthlyRefundsByCat = LinkedHashMap<String, Double>()

        val bankAccMap = LinkedHashMap<String, BankSummaryItem>()
        val accountIdToBank = HashMap<String, String>()
        for (acc in accounts) {
            accountIdToBank[acc.id] = acc.bankName
            val rec = ReconciliationEngine.reconcileAccountLedger(acc, sortedValid, adjustments, snapshots)
            val prev = bankAccMap[acc.bankName] ?: BankSummaryItem(acc.bankName, 0, 0.0, 0.0, 0.0, 0)
            bankAccMap[acc.bankName] = prev.copy(
                accountCount = prev.accountCount + 1,
                balance = MoneyMath.add(prev.balance, if (acc.accountType == "CREDIT_CARD") -rec.closingBalance else rec.closingBalance)
            )
        }

        for (tx in sortedValid) {
            val bName = tx.accountId?.let { accountIdToBank[it] } ?: tx.bankName
            val bPrev = bankAccMap[bName] ?: BankSummaryItem(bName, 0, 0.0, 0.0, 0.0, 0)
            bankAccMap[bName] = bPrev.copy(
                totalCredit = MoneyMath.add(bPrev.totalCredit, if (tx.direction == "CREDIT") tx.amount else 0.0),
                totalDebit = MoneyMath.add(bPrev.totalDebit, if (tx.direction == "DEBIT") tx.amount else 0.0),
                txCount = bPrev.txCount + 1
            )

            val dayKey = toIstDateKey(tx.transactionDateMs)
            val monthKey = dayKey.substring(0, 7)

            if (isRefund(tx)) {
                val rDetail = refundMatches[tx.localId]
                if (rDetail != null && !rDetail.isUnmatched && rDetail.matchedAmount > 0.0) {
                    if (monthKey == currentMonthKey) {
                        refundsTotal = MoneyMath.add(refundsTotal, rDetail.matchedAmount)
                        val rCat = rDetail.originalCategoryName ?: tx.categoryName ?: "Uncategorized"
                        monthlyRefundsByCat[rCat] = MoneyMath.add(monthlyRefundsByCat[rCat] ?: 0.0, rDetail.matchedAmount)
                    }
                    monthMap[monthKey]?.let { mb ->
                        monthMap[monthKey] = mb.copy(expense = maxOf(0.0, MoneyMath.subtract(mb.expense, rDetail.matchedAmount)))
                    }
                } else if (monthKey == currentMonthKey) {
                    unmatchedRefundsTotal = MoneyMath.add(unmatchedRefundsTotal, tx.amount)
                }
                continue
            }

            if (tx.transactionType == "CC_BILL_PAYMENT" || ccAllocations.containsKey(tx.localId)) {
                val alloc = ccAllocations[tx.localId]
                if (monthKey == currentMonthKey && alloc != null && !alloc.skipDuplicateCreditLeg) {
                    unmatchedCcTotal = MoneyMath.add(unmatchedCcTotal, alloc.unmatchedAmount)
                    openingDebtSettledTotal = MoneyMath.add(openingDebtSettledTotal, alloc.openingDebtSettled)
                }
                continue
            }

            if (transferPairs.containsKey(tx.localId) || tx.isSelfTransfer || tx.transactionType == "TRANSFER") continue

            when (resolveEffectiveTransactionType(tx)) {
                "INVESTMENT" -> {
                    if (monthKey == currentMonthKey) investmentsTotal = MoneyMath.add(investmentsTotal, tx.amount)
                    continue
                }
                "LOAN_DISBURSAL" -> {
                    if (monthKey == currentMonthKey) loanCreditsTotal = MoneyMath.add(loanCreditsTotal, tx.amount)
                    continue
                }
                "LOAN_REPAYMENT" -> {
                    if (monthKey == currentMonthKey) loanRepaymentsTotal = MoneyMath.add(loanRepaymentsTotal, tx.amount)
                    continue
                }
                "ATM_WITHDRAWAL", "CASH_WITHDRAWAL" -> {
                    if (monthKey == currentMonthKey) cashWithdrawalsTotal = MoneyMath.add(cashWithdrawalsTotal, tx.amount)
                    continue
                }
                "CASH_DEPOSIT" -> {
                    if (monthKey == currentMonthKey) cashDepositsTotal = MoneyMath.add(cashDepositsTotal, tx.amount)
                    continue
                }
            }

            if (isCashback(tx)) {
                if (monthKey == currentMonthKey) cashbackTotal = MoneyMath.add(cashbackTotal, tx.amount)
                continue
            }

            if (tx.isExcludedFromTotals) continue

            dailyMap[dayKey]?.let { bucket ->
                dailyMap[dayKey] = if (tx.direction == "CREDIT") {
                    bucket.copy(income = MoneyMath.add(bucket.income, tx.amount))
                } else {
                    bucket.copy(expense = MoneyMath.add(bucket.expense, tx.amount))
                }
            }
            monthMap[monthKey]?.let { mb ->
                monthMap[monthKey] = if (tx.direction == "CREDIT") {
                    mb.copy(income = MoneyMath.add(mb.income, tx.amount))
                } else {
                    mb.copy(expense = MoneyMath.add(mb.expense, tx.amount))
                }
            }

            if (dayKey == todayKey) {
                todayTxCount++
                if (tx.direction == "CREDIT") {
                    todayIncome = MoneyMath.add(todayIncome, tx.amount)
                } else {
                    todayExpenses = MoneyMath.add(todayExpenses, tx.amount)
                    val catName = tx.categoryName ?: "Uncategorized"
                    todayCategoryTotals[catName] = MoneyMath.add(todayCategoryTotals[catName] ?: 0.0, tx.amount)
                }
            } else if (dayKey == yesterdayKey && tx.direction == "DEBIT") {
                yesterdayExpenses = MoneyMath.add(yesterdayExpenses, tx.amount)
            }

            if (monthKey == currentMonthKey) {
                if (tx.direction == "CREDIT") {
                    monthlyIncome = MoneyMath.add(monthlyIncome, tx.amount)
                } else {
                    monthlyGrossExpense = MoneyMath.add(monthlyGrossExpense, tx.amount)
                    val catName = tx.categoryName ?: "Uncategorized"
                    val catColor = tx.categoryColor ?: "#94A3B8"
                    val cur = monthlyCatTotals[catName] ?: Triple(0.0, catColor, 0)
                    monthlyCatTotals[catName] = Triple(MoneyMath.add(cur.first, tx.amount), catColor, cur.third + 1)
                }
            }
        }

        val monthlyExpense = maxOf(0.0, MoneyMath.subtract(monthlyGrossExpense, refundsTotal))
        val netSavings = MoneyMath.subtract(monthlyIncome, monthlyExpense)
        val savingsRate = if (monthlyIncome > 0.0) MoneyMath.round2((netSavings / monthlyIncome) * 100.0) else 0.0
        val expenseDeltaPct = if (yesterdayExpenses > 0.0) {
            MoneyMath.round2(((todayExpenses - yesterdayExpenses) / yesterdayExpenses) * 100.0)
        } else null
        val topCategoryToday = todayCategoryTotals.maxByOrNull { it.value }?.key

        val adjustedCatMap = monthlyCatTotals.entries.mapNotNull { (name, triple) ->
            val refundForCat = monthlyRefundsByCat[name] ?: 0.0
            val netAmt = maxOf(0.0, MoneyMath.subtract(triple.first, refundForCat))
            if (netAmt > 0.0) Triple(name, netAmt, Pair(triple.second, triple.third)) else null
        }
        val catTotalSum = MoneyMath.sum(adjustedCatMap.map { it.second }).coerceAtLeast(1.0)
        val breakdown = adjustedCatMap
            .sortedByDescending { it.second }
            .map { (name, amt, meta) ->
                CategoryBreakdownItem(name, amt, MoneyMath.percentage(amt, catTotalSum), meta.first, meta.second)
            }

        val prevCal = Calendar.getInstance(istZone, Locale.US).apply {
            timeInMillis = nowMs
            set(Calendar.DAY_OF_MONTH, 1)
            add(Calendar.MONTH, -1)
        }
        val prevMonthFlow = monthMap[monthKeyFmt.format(prevCal.time)]
        val (monthlyIncPct, monthlyIncStatus) = computeComparison(monthlyIncome, prevMonthFlow?.income ?: 0.0)
        val (monthlyExpPct, monthlyExpStatus) = computeComparison(monthlyExpense, prevMonthFlow?.expense ?: 0.0)

        val dailyList = dailyMap.values.toList()
        val sparklineReversed = ArrayList<Double>(dailyList.size)
        var runningBal = totalBalance
        for (idx in dailyList.indices.reversed()) {
            sparklineReversed.add(runningBal)
            val pt = dailyList[idx]
            runningBal = MoneyMath.subtract(runningBal, MoneyMath.subtract(pt.income, pt.expense))
        }
        val balanceSparkline = sparklineReversed.reversed()
        val startBal14d = balanceSparkline.firstOrNull() ?: totalBalance
        val balanceChangePct = if (abs(startBal14d) > 0.01 && dailyList.any { it.income > 0.0 || it.expense > 0.0 }) {
            MoneyMath.round2(((totalBalance - startBal14d) / abs(startBal14d)) * 100.0)
        } else null

        return DashboardStats(
            totalBalance = totalBalance,
            totalAssets = totalAssets,
            creditOutstanding = creditOutstanding,
            netWorth = netWorth,
            monthlyIncome = MoneyMath.round2(monthlyIncome),
            monthlyExpense = MoneyMath.round2(monthlyExpense),
            netSavings = netSavings,
            savingsRate = savingsRate,
            refundsTotal = MoneyMath.round2(refundsTotal),
            cashbackTotal = MoneyMath.round2(cashbackTotal),
            today = TodaySummary(
                income = MoneyMath.round2(todayIncome),
                expenses = MoneyMath.round2(todayExpenses),
                net = MoneyMath.subtract(todayIncome, todayExpenses),
                transactionCount = todayTxCount,
                topCategory = topCategoryToday,
                yesterdayExpenses = MoneyMath.round2(yesterdayExpenses),
                expenseDeltaPct = expenseDeltaPct
            ),
            cashFlow6Months = monthMap.values.toList(),
            dailyTrend14Days = dailyList,
            categoryBreakdown = breakdown,
            bankSummary = bankAccMap.values.sortedByDescending { it.balance },
            balanceSparkline = balanceSparkline,
            balanceChangePct = balanceChangePct,
            monthlyIncomeChangePct = monthlyIncPct,
            monthlyExpenseChangePct = monthlyExpPct,
            totalLiabilities = totalLiabilities,
            investmentsTotal = MoneyMath.round2(investmentsTotal),
            loanCreditsTotal = MoneyMath.round2(loanCreditsTotal),
            loanRepaymentsTotal = MoneyMath.round2(loanRepaymentsTotal),
            cashWithdrawalsTotal = MoneyMath.round2(cashWithdrawalsTotal),
            cashDepositsTotal = MoneyMath.round2(cashDepositsTotal),
            unmatchedCcPaymentsTotal = MoneyMath.round2(unmatchedCcTotal),
            unmatchedRefundsTotal = MoneyMath.round2(unmatchedRefundsTotal),
            openingDebtSettledTotal = MoneyMath.round2(openingDebtSettledTotal),
            monthlyIncomeComparisonStatus = monthlyIncStatus,
            monthlyExpenseComparisonStatus = monthlyExpStatus
        )
    }

    fun computePeriodAnalytics(
        period: AnalyticsPeriod,
        accounts: List<AccountEntity>,
        transactions: List<TransactionEntity>,
        customStartMs: Long? = null,
        customEndMs: Long? = null,
        nowMs: Long = System.currentTimeMillis(),
        snapshots: List<AccountBalanceSnapshotEntity> = emptyList(),
        adjustments: List<AccountBalanceAdjustmentEntity> = emptyList()
    ): PeriodAnalytics {
        val cal = Calendar.getInstance(istZone, Locale.US).apply { timeInMillis = nowMs }
        val curY = cal.get(Calendar.YEAR)
        val curM = cal.get(Calendar.MONTH) + 1
        val curD = cal.get(Calendar.DAY_OF_MONTH)

        val dayFmt = SimpleDateFormat("d MMM", Locale.US).apply { timeZone = istZone }
        val monthYearFmt = SimpleDateFormat("MMMM yyyy", Locale.US).apply { timeZone = istZone }

        val startMs: Long
        val endMs: Long
        val prevStartMs: Long
        val prevEndMs: Long
        val days: Int
        val subtitle: String
        val prevLabel: String

        when (period) {
            AnalyticsPeriod.TODAY -> {
                startMs = startOfIstDay(curY, curM, curD)
                endMs = endOfIstDay(curY, curM, curD)
                prevStartMs = startMs - 86_400_000L
                prevEndMs = endMs - 86_400_000L
                days = 1
                subtitle = "Today (${dayFmt.format(Date(startMs))})"
                prevLabel = "vs Yesterday"
            }
            AnalyticsPeriod.YESTERDAY -> {
                val yCal = Calendar.getInstance(istZone, Locale.US).apply {
                    timeInMillis = nowMs
                    add(Calendar.DAY_OF_MONTH, -1)
                }
                startMs = startOfIstDay(yCal.get(Calendar.YEAR), yCal.get(Calendar.MONTH) + 1, yCal.get(Calendar.DAY_OF_MONTH))
                endMs = endOfIstDay(yCal.get(Calendar.YEAR), yCal.get(Calendar.MONTH) + 1, yCal.get(Calendar.DAY_OF_MONTH))
                prevStartMs = startMs - 86_400_000L
                prevEndMs = endMs - 86_400_000L
                days = 1
                subtitle = "Yesterday (${dayFmt.format(Date(startMs))})"
                prevLabel = "vs Day Before"
            }
            AnalyticsPeriod.THIS_WEEK -> {
                val dow = cal.get(Calendar.DAY_OF_WEEK)
                val offsetFromMon = if (dow == Calendar.SUNDAY) 6 else dow - Calendar.MONDAY
                val wCal = Calendar.getInstance(istZone, Locale.US).apply {
                    timeInMillis = nowMs
                    add(Calendar.DAY_OF_MONTH, -offsetFromMon)
                }
                startMs = startOfIstDay(wCal.get(Calendar.YEAR), wCal.get(Calendar.MONTH) + 1, wCal.get(Calendar.DAY_OF_MONTH))
                endMs = endOfIstDay(curY, curM, curD)
                prevStartMs = startMs - 7 * 86_400_000L
                prevEndMs = startMs - 1L
                days = offsetFromMon + 1
                subtitle = "This Week (${dayFmt.format(Date(startMs))} – Today)"
                prevLabel = "vs Last Week"
            }
            AnalyticsPeriod.PREVIOUS_MONTH -> {
                val pmCal = Calendar.getInstance(istZone, Locale.US).apply {
                    timeInMillis = nowMs
                    set(Calendar.DAY_OF_MONTH, 1)
                    add(Calendar.MONTH, -1)
                }
                val pmY = pmCal.get(Calendar.YEAR)
                val pmM = pmCal.get(Calendar.MONTH) + 1
                val pmDays = pmCal.getActualMaximum(Calendar.DAY_OF_MONTH)
                startMs = startOfIstDay(pmY, pmM, 1)
                endMs = endOfIstDay(pmY, pmM, pmDays)

                val pm2Cal = (pmCal.clone() as Calendar).apply { add(Calendar.MONTH, -1) }
                prevStartMs = startOfIstDay(pm2Cal.get(Calendar.YEAR), pm2Cal.get(Calendar.MONTH) + 1, 1)
                prevEndMs = endOfIstDay(pm2Cal.get(Calendar.YEAR), pm2Cal.get(Calendar.MONTH) + 1, pm2Cal.getActualMaximum(Calendar.DAY_OF_MONTH))
                days = pmDays
                subtitle = monthYearFmt.format(Date(startMs))
                prevLabel = "vs 2 Months Ago"
            }
            AnalyticsPeriod.THREE_MONTHS -> {
                val sCal = Calendar.getInstance(istZone, Locale.US).apply {
                    timeInMillis = nowMs
                    set(Calendar.DAY_OF_MONTH, 1)
                    add(Calendar.MONTH, -2)
                }
                startMs = startOfIstDay(sCal.get(Calendar.YEAR), sCal.get(Calendar.MONTH) + 1, 1)
                endMs = endOfIstDay(curY, curM, curD)
                val psCal = (sCal.clone() as Calendar).apply { add(Calendar.MONTH, -3) }
                prevStartMs = startOfIstDay(psCal.get(Calendar.YEAR), psCal.get(Calendar.MONTH) + 1, 1)
                prevEndMs = startMs - 1L
                days = (((endMs - startMs) / 86_400_000L) + 1).toInt().coerceAtLeast(1)
                subtitle = "Last 3 Months"
                prevLabel = "vs Prior 3 Months"
            }
            AnalyticsPeriod.SIX_MONTHS -> {
                val sCal = Calendar.getInstance(istZone, Locale.US).apply {
                    timeInMillis = nowMs
                    set(Calendar.DAY_OF_MONTH, 1)
                    add(Calendar.MONTH, -5)
                }
                startMs = startOfIstDay(sCal.get(Calendar.YEAR), sCal.get(Calendar.MONTH) + 1, 1)
                endMs = endOfIstDay(curY, curM, curD)
                val psCal = (sCal.clone() as Calendar).apply { add(Calendar.MONTH, -6) }
                prevStartMs = startOfIstDay(psCal.get(Calendar.YEAR), psCal.get(Calendar.MONTH) + 1, 1)
                prevEndMs = startMs - 1L
                days = (((endMs - startMs) / 86_400_000L) + 1).toInt().coerceAtLeast(1)
                subtitle = "Last 6 Months"
                prevLabel = "vs Prior 6 Months"
            }
            AnalyticsPeriod.ONE_YEAR -> {
                val sCal = Calendar.getInstance(istZone, Locale.US).apply {
                    timeInMillis = nowMs
                    set(Calendar.DAY_OF_MONTH, 1)
                    add(Calendar.MONTH, -11)
                }
                startMs = startOfIstDay(sCal.get(Calendar.YEAR), sCal.get(Calendar.MONTH) + 1, 1)
                endMs = endOfIstDay(curY, curM, curD)
                val psCal = (sCal.clone() as Calendar).apply { add(Calendar.MONTH, -12) }
                prevStartMs = startOfIstDay(psCal.get(Calendar.YEAR), psCal.get(Calendar.MONTH) + 1, 1)
                prevEndMs = startMs - 1L
                days = (((endMs - startMs) / 86_400_000L) + 1).toInt().coerceAtLeast(1)
                subtitle = "Last 12 Months"
                prevLabel = "vs Prior 12 Months"
            }
            AnalyticsPeriod.CURRENT_YEAR -> {
                startMs = startOfIstDay(curY, 1, 1)
                endMs = endOfIstDay(curY, curM, curD)
                prevStartMs = startOfIstDay(curY - 1, 1, 1)
                prevEndMs = endOfIstDay(curY - 1, 12, 31)
                days = (((endMs - startMs) / 86_400_000L) + 1).toInt().coerceAtLeast(1)
                subtitle = "Year $curY"
                prevLabel = "vs ${curY - 1}"
            }
            AnalyticsPeriod.FINANCIAL_YEAR -> {
                val fyStartYear = if (curM >= 4) curY else curY - 1
                startMs = startOfIstDay(fyStartYear, 4, 1)
                val fyMaxEnd = endOfIstDay(fyStartYear + 1, 3, 31)
                val todayEnd = endOfIstDay(curY, curM, curD)
                endMs = minOf(todayEnd, fyMaxEnd)
                prevStartMs = startOfIstDay(fyStartYear - 1, 4, 1)
                prevEndMs = endOfIstDay(fyStartYear, 3, 31)
                days = (((endMs - startMs) / 86_400_000L) + 1).toInt().coerceAtLeast(1)
                subtitle = "FY $fyStartYear-${(fyStartYear + 1) % 100}"
                prevLabel = "vs FY ${fyStartYear - 1}-${fyStartYear % 100}"
            }
            AnalyticsPeriod.CUSTOM -> {
                val s = customStartMs ?: startOfIstDay(curY, curM, 1)
                val e = customEndMs ?: endOfIstDay(curY, curM, curD)
                startMs = minOf(s, e)
                endMs = maxOf(s, e)
                days = (((endMs - startMs) / 86_400_000L) + 1).toInt().coerceAtLeast(1)
                prevEndMs = startMs - 1L
                prevStartMs = startMs - days * 86_400_000L
                subtitle = "${dayFmt.format(Date(startMs))} – ${dayFmt.format(Date(endMs))}"
                prevLabel = "vs Prior Period"
            }
            AnalyticsPeriod.THIS_MONTH -> {
                startMs = startOfIstDay(curY, curM, 1)
                endMs = endOfIstDay(curY, curM, cal.getActualMaximum(Calendar.DAY_OF_MONTH))
                val pmCal = Calendar.getInstance(istZone, Locale.US).apply {
                    timeInMillis = nowMs
                    set(Calendar.DAY_OF_MONTH, 1)
                    add(Calendar.MONTH, -1)
                }
                prevStartMs = startOfIstDay(pmCal.get(Calendar.YEAR), pmCal.get(Calendar.MONTH) + 1, 1)
                prevEndMs = endOfIstDay(pmCal.get(Calendar.YEAR), pmCal.get(Calendar.MONTH) + 1, pmCal.getActualMaximum(Calendar.DAY_OF_MONTH))
                days = curD.coerceAtLeast(1)
                subtitle = monthYearFmt.format(Date(startMs))
                prevLabel = "vs Previous Month"
            }
        }

        val accountMap = accounts.associateBy { it.id }
        val sortedValid = transactions
            .filter { it.transactionStatus != "FAILED" && it.transactionStatus != "REVERSED" && it.duplicateStatus != "EXACT_DUPLICATE" }
            .sortedWith(txComparator)
        val transferPairs = pairTransferPartners(sortedValid, accountMap)
        val refundMatches = matchRefundsStrict(sortedValid)
        val ccAllocations = computeCcPaymentAllocations(accounts, sortedValid, transferPairs)

        val activeTxns = sortedValid.filter { it.transactionDateMs in startMs..endMs }
        val prevTxns = sortedValid.filter { it.transactionDateMs in prevStartMs..prevEndMs }

        var totalIn = 0.0
        var grossOut = 0.0
        var refunds = 0.0
        var unmatchedRefunds = 0.0
        var cashback = 0.0
        var investments = 0.0
        var loanCredits = 0.0
        var loanRepayments = 0.0
        var cashWithdrawals = 0.0
        var cashDeposits = 0.0
        var unmatchedCc = 0.0
        var openingDebtSettled = 0.0
        var validCount = 0
        var highestExpense: TransactionEntity? = null

        val catMap = LinkedHashMap<String, Triple<Double, String, Int>>()
        val catRefunds = LinkedHashMap<String, Double>()
        val merchMap = LinkedHashMap<String, Pair<Double, Int>>()
        val bankMap = LinkedHashMap<String, BankSummaryItem>()
        val accountIdToBank = accounts.associate { it.id to it.bankName }

        for (acc in accounts) {
            val rec = ReconciliationEngine.reconcileAccountLedger(acc, sortedValid, adjustments, snapshots)
            val prev = bankMap[acc.bankName] ?: BankSummaryItem(acc.bankName, 0, 0.0, 0.0, 0.0, 0)
            bankMap[acc.bankName] = prev.copy(
                accountCount = prev.accountCount + 1,
                balance = MoneyMath.add(prev.balance, if (acc.accountType == "CREDIT_CARD") -rec.closingBalance else rec.closingBalance)
            )
        }

        for (tx in activeTxns) {
            val bName = tx.accountId?.let { accountIdToBank[it] } ?: tx.bankName
            val bPrev = bankMap[bName] ?: BankSummaryItem(bName, 0, 0.0, 0.0, 0.0, 0)
            bankMap[bName] = bPrev.copy(
                totalCredit = MoneyMath.add(bPrev.totalCredit, if (tx.direction == "CREDIT") tx.amount else 0.0),
                totalDebit = MoneyMath.add(bPrev.totalDebit, if (tx.direction == "DEBIT") tx.amount else 0.0),
                txCount = bPrev.txCount + 1
            )

            if (isRefund(tx)) {
                validCount++
                val match = refundMatches[tx.localId]
                if (match != null && !match.isUnmatched && match.matchedAmount > 0.0) {
                    refunds = MoneyMath.add(refunds, match.matchedAmount)
                    val catName = match.originalCategoryName ?: tx.categoryName ?: "Uncategorized"
                    catRefunds[catName] = MoneyMath.add(catRefunds[catName] ?: 0.0, match.matchedAmount)
                } else {
                    unmatchedRefunds = MoneyMath.add(unmatchedRefunds, tx.amount)
                }
                continue
            }

            if (tx.transactionType == "CC_BILL_PAYMENT" || ccAllocations.containsKey(tx.localId)) {
                val alloc = ccAllocations[tx.localId]
                if (alloc != null && !alloc.skipDuplicateCreditLeg) {
                    validCount++
                    unmatchedCc = MoneyMath.add(unmatchedCc, alloc.unmatchedAmount)
                    openingDebtSettled = MoneyMath.add(openingDebtSettled, alloc.openingDebtSettled)
                }
                continue
            }

            if (transferPairs.containsKey(tx.localId) || tx.isSelfTransfer || tx.transactionType == "TRANSFER") continue

            validCount++
            when (resolveEffectiveTransactionType(tx)) {
                "INVESTMENT" -> { investments = MoneyMath.add(investments, tx.amount); continue }
                "LOAN_DISBURSAL" -> { loanCredits = MoneyMath.add(loanCredits, tx.amount); continue }
                "LOAN_REPAYMENT" -> { loanRepayments = MoneyMath.add(loanRepayments, tx.amount); continue }
                "ATM_WITHDRAWAL", "CASH_WITHDRAWAL" -> { cashWithdrawals = MoneyMath.add(cashWithdrawals, tx.amount); continue }
                "CASH_DEPOSIT" -> { cashDeposits = MoneyMath.add(cashDeposits, tx.amount); continue }
            }

            if (isCashback(tx)) {
                cashback = MoneyMath.add(cashback, tx.amount)
                continue
            }

            if (tx.isExcludedFromTotals) continue

            if (tx.direction == "CREDIT") {
                totalIn = MoneyMath.add(totalIn, tx.amount)
            } else {
                grossOut = MoneyMath.add(grossOut, tx.amount)
                if (highestExpense == null || tx.amount > highestExpense.amount) {
                    highestExpense = tx
                }
                val catName = tx.categoryName ?: "Uncategorized"
                val catColor = tx.categoryColor ?: "#94A3B8"
                val prevC = catMap[catName] ?: Triple(0.0, catColor, 0)
                catMap[catName] = Triple(MoneyMath.add(prevC.first, tx.amount), catColor, prevC.third + 1)

                val mName = (tx.merchant ?: "Unknown Merchant").trim()
                val prevM = merchMap[mName] ?: (0.0 to 0)
                merchMap[mName] = MoneyMath.add(prevM.first, tx.amount) to (prevM.second + 1)
            }
        }

        val totalOut = maxOf(0.0, MoneyMath.subtract(grossOut, refunds))

        var prevIn = 0.0
        var prevGrossOut = 0.0
        var prevRefunds = 0.0
        for (tx in prevTxns) {
            if (isRefund(tx)) {
                val m = refundMatches[tx.localId]
                if (m != null && !m.isUnmatched) prevRefunds = MoneyMath.add(prevRefunds, m.matchedAmount)
                continue
            }
            if (tx.transactionType == "CC_BILL_PAYMENT" || ccAllocations.containsKey(tx.localId)) continue
            if (transferPairs.containsKey(tx.localId) || isExcludedFromTotals(tx)) continue
            if (tx.direction == "CREDIT") {
                if (!isCashback(tx)) prevIn = MoneyMath.add(prevIn, tx.amount)
            } else {
                prevGrossOut = MoneyMath.add(prevGrossOut, tx.amount)
            }
        }
        val prevOut = maxOf(0.0, MoneyMath.subtract(prevGrossOut, prevRefunds))

        val net = MoneyMath.subtract(totalIn, totalOut)
        val savingsRate = if (totalIn > 0.0) MoneyMath.round2((net / totalIn) * 100.0) else 0.0
        val avgDaily = MoneyMath.round2(totalOut / days)
        val (incDelta, incStatus) = computeComparison(totalIn, prevIn)
        val (expDelta, expStatus) = computeComparison(totalOut, prevOut)

        val adjustedCats = catMap.entries.mapNotNull { (name, triple) ->
            val netAmt = maxOf(0.0, MoneyMath.subtract(triple.first, catRefunds[name] ?: 0.0))
            if (netAmt > 0.0) Triple(name, netAmt, Pair(triple.second, triple.third)) else null
        }
        val catSum = MoneyMath.sum(adjustedCats.map { it.second }).coerceAtLeast(1.0)
        val categories = adjustedCats
            .sortedByDescending { it.second }
            .map { (name, amt, meta) ->
                CategoryBreakdownItem(name, amt, MoneyMath.percentage(amt, catSum), meta.first, meta.second)
            }

        val merchants = merchMap.entries
            .sortedByDescending { it.value.first }
            .take(10)
            .map { MerchantRankItem(it.key, it.value.first, it.value.second) }

        val insights = ArrayList<String>()
        if (categories.isNotEmpty()) {
            val topCat = categories.first()
            insights.add("Highest spending category is ${topCat.name} (${topCat.percentage}% of net outflow).")
        }
        if (expDelta != null) {
            if (expDelta > 10.0) insights.add("Spending is up ${expDelta}% $prevLabel.")
            else if (expDelta < -5.0) insights.add("Spending is down ${abs(expDelta)}% $prevLabel.")
        }
        if (unmatchedCc > 0.0) {
            insights.add("₹${unmatchedCc.roundToInt()} in unmatched credit card bill payments flagged separately without prior spend history.")
        }
        if (totalIn > 0.0) {
            insights.add("Savings rate is ${savingsRate}% (${if (net >= 0) "surplus" else "deficit"} of ₹${abs(net).roundToInt()}) for $subtitle.")
        }
        if (highestExpense != null && avgDaily > 0.0 && highestExpense.amount > avgDaily * 2.5) {
            insights.add("Unusual spike: ${highestExpense.merchant ?: "Transaction"} of ₹${highestExpense.amount.roundToInt()} is ${(highestExpense.amount / avgDaily).roundToInt()}x your daily average.")
        }
        if (refunds > 0.0 || cashback > 0.0) {
            insights.add("Recovered ₹${MoneyMath.add(refunds, cashback).roundToInt()} via matched refunds & cashback.")
        }

        val activityBuckets = LinkedHashMap<String, DailyTrendPoint>()
        val useMonthlyBuckets = days > 35
        val bucketKeyFmt = SimpleDateFormat(if (useMonthlyBuckets) "yyyy-MM" else "yyyy-MM-dd", Locale.US).apply { timeZone = istZone }
        val bucketLblFmt = SimpleDateFormat(if (useMonthlyBuckets) "MMM yy" else "d MMM", Locale.US).apply { timeZone = istZone }
        val cursorCal = Calendar.getInstance(istZone, Locale.US).apply { timeInMillis = startMs }
        while (cursorCal.timeInMillis <= endMs) {
            val key = bucketKeyFmt.format(cursorCal.time)
            if (!activityBuckets.containsKey(key)) {
                activityBuckets[key] = DailyTrendPoint(key, bucketLblFmt.format(cursorCal.time), 0.0, 0.0)
            }
            cursorCal.add(if (useMonthlyBuckets) Calendar.MONTH else Calendar.DAY_OF_MONTH, 1)
        }
        for (tx in activeTxns) {
            if (isRefund(tx)) {
                val m = refundMatches[tx.localId]
                if (m != null && !m.isUnmatched && m.matchedAmount > 0.0) {
                    val bKey = bucketKeyFmt.format(Date(tx.transactionDateMs))
                    activityBuckets[bKey]?.let { b ->
                        activityBuckets[bKey] = b.copy(expense = maxOf(0.0, MoneyMath.subtract(b.expense, m.matchedAmount)))
                    }
                }
                continue
            }
            if (tx.transactionType == "CC_BILL_PAYMENT" || ccAllocations.containsKey(tx.localId)) continue
            if (transferPairs.containsKey(tx.localId) || isExcludedFromTotals(tx) || isCashback(tx)) continue
            val bKey = bucketKeyFmt.format(Date(tx.transactionDateMs))
            activityBuckets[bKey]?.let { b ->
                activityBuckets[bKey] = if (tx.direction == "CREDIT") {
                    b.copy(income = MoneyMath.add(b.income, tx.amount))
                } else {
                    b.copy(expense = MoneyMath.add(b.expense, tx.amount))
                }
            }
        }

        return PeriodAnalytics(
            period = period,
            subtitle = subtitle,
            prevLabel = prevLabel,
            totalIncome = MoneyMath.round2(totalIn),
            totalExpense = totalOut,
            netSavings = net,
            savingsRate = savingsRate,
            avgDailySpend = avgDaily,
            refundsTotal = MoneyMath.round2(refunds),
            cashbackTotal = MoneyMath.round2(cashback),
            validTxCount = validCount,
            incomeChangePct = incDelta,
            expenseChangePct = expDelta,
            highestExpense = highestExpense,
            categoryBreakdown = categories,
            topMerchants = merchants,
            bankSummary = bankMap.values.sortedByDescending { it.totalDebit + it.totalCredit },
            insights = insights,
            activityTrend = activityBuckets.values.toList(),
            unmatchedCcPaymentsTotal = MoneyMath.round2(unmatchedCc),
            investmentsTotal = MoneyMath.round2(investments),
            loanCreditsTotal = MoneyMath.round2(loanCredits),
            loanRepaymentsTotal = MoneyMath.round2(loanRepayments),
            cashWithdrawalsTotal = MoneyMath.round2(cashWithdrawals),
            cashDepositsTotal = MoneyMath.round2(cashDeposits),
            unmatchedRefundsTotal = MoneyMath.round2(unmatchedRefunds),
            openingDebtSettledTotal = MoneyMath.round2(openingDebtSettled),
            incomeComparisonStatus = incStatus,
            expenseComparisonStatus = expStatus
        )
    }
}
