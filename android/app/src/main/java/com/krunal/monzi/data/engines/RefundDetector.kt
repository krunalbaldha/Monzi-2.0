package com.krunal.monzi.data.engines

import com.krunal.monzi.data.RefundRecordEntity
import com.krunal.monzi.data.TransactionEntity
import com.krunal.monzi.util.MoneyMath
import java.util.Locale
import java.util.UUID

data class RefundDetectionOutcome(
    val refundRecord: RefundRecordEntity,
    val matchedOriginalTransaction: TransactionEntity?
)

object RefundDetector {

    private const val REFUND_LOOKBACK_MS = 90L * 24L * 60L * 60L * 1000L

    fun detectRefund(
        creditTxn: TransactionEntity,
        existingTxns: List<TransactionEntity>,
        userId: String,
        existingRefunds: List<RefundRecordEntity> = emptyList()
    ): RefundDetectionOutcome? {
        if (creditTxn.direction != "CREDIT") return null
        val isRefundCandidate = creditTxn.isRefund ||
            creditTxn.transactionType == "REFUND" ||
            creditTxn.transactionType == "REVERSAL"
        if (!isRefundCandidate) return null

        val minDate = creditTxn.transactionDateMs - REFUND_LOOKBACK_MS
        val refundMerchant = norm(creditTxn.merchant)

        // Track cumulative refunds already linked to each original transaction (Audit #8)
        val alreadyRefundedByOrig = HashMap<String, Double>()
        for (r in existingRefunds) {
            val origId = r.originalTransactionId ?: continue
            if (r.refundTransactionId == creditTxn.localId) continue
            alreadyRefundedByOrig[origId] = MoneyMath.add(alreadyRefundedByOrig[origId] ?: 0.0, r.refundAmount)
        }

        val candidates = existingTxns.filter { orig ->
            val alreadyRefunded = alreadyRefundedByOrig[orig.localId] ?: 0.0
            val remainingRefundable = MoneyMath.subtract(orig.amount, alreadyRefunded)
            orig.localId != creditTxn.localId &&
                orig.direction == "DEBIT" &&
                orig.transactionStatus != "FAILED" &&
                orig.transactionStatus != "REVERSED" &&
                orig.duplicateStatus != "EXACT_DUPLICATE" &&
                !orig.isSelfTransfer &&
                orig.transactionType !in listOf("TRANSFER", "CC_BILL_PAYMENT", "INVESTMENT", "LOAN_REPAYMENT") &&
                orig.transactionDateMs in minDate..creditTxn.transactionDateMs &&
                remainingRefundable + 0.01 >= creditTxn.amount
        }

        val credRef = creditTxn.referenceId?.trim().orEmpty()
        val bestMatch = candidates
            .mapNotNull { orig ->
                val sameAccount = !orig.accountId.isNullOrBlank() && orig.accountId == creditTxn.accountId
                val origMerchant = norm(orig.merchant)
                val sim = if (refundMerchant.isNotEmpty() && origMerchant.isNotEmpty()) {
                    DuplicateDetector.merchantSimilarity(refundMerchant, origMerchant)
                } else 0.0
                val merchantOverlap = sim >= 0.5
                val sameAmount = MoneyMath.absDiff(orig.amount, creditTxn.amount) <= 0.01
                val origRef = orig.referenceId?.trim().orEmpty()
                val sameRef = credRef.length >= 6 && origRef.length >= 6 && credRef.equals(origRef, ignoreCase = true)

                // Never match cross-merchant/cross-account by amount alone
                if (!sameRef && !merchantOverlap) {
                    return@mapNotNull null
                }

                val score = (if (sameRef) 10 else 0) +
                    (if (sim >= 0.8) 6 else if (merchantOverlap) 4 else 0) +
                    (if (sameAccount) 3 else 0) +
                    (if (sameAmount) 2 else 1)

                if (score >= 6) orig to score else null
            }
            .maxByOrNull { it.second }
            ?.first

        val refundType = when {
            creditTxn.transactionType == "REVERSAL" -> "REVERSAL"
            bestMatch == null -> "UNMATCHED_REFUND"
            MoneyMath.absDiff(bestMatch.amount, creditTxn.amount) <= 0.01 -> "FULL_REFUND"
            else -> "PARTIAL_REFUND"
        }

        val status = when {
            bestMatch == null -> "UNMATCHED_REFUND"
            refundType == "FULL_REFUND" -> "FULL_REFUND"
            refundType == "PARTIAL_REFUND" -> "PARTIAL_REFUND"
            else -> "MATCHED_TO_ORIGINAL"
        }

        val record = RefundRecordEntity(
            id = UUID.randomUUID().toString(),
            userId = userId,
            refundTransactionId = creditTxn.localId,
            originalTransactionId = bestMatch?.localId,
            refundType = refundType,
            refundAmount = MoneyMath.round2(creditTxn.amount),
            status = status
        )
        return RefundDetectionOutcome(record, bestMatch)
    }

    private fun norm(s: String?): String =
        (s ?: "").lowercase(Locale.US).replace(Regex("[^a-z0-9]"), "")
}
