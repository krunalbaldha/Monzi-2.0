package com.krunal.monzi.data.engines

import com.krunal.monzi.data.AccountEntity
import com.krunal.monzi.data.TransactionEntity
import com.krunal.monzi.data.TransferRecordEntity
import com.krunal.monzi.util.MoneyMath
import java.util.Locale
import java.util.UUID
import kotlin.math.abs

data class TransferDetectionOutcome(
    val transferRecord: TransferRecordEntity,
    val debitTransactionId: String?,
    val creditTransactionId: String?
)

object TransferDetector {

    private const val TRANSFER_WINDOW_MS = 24L * 60L * 60L * 1000L
    private const val TIGHT_GENERIC_WINDOW_MS = 30L * 60L * 1000L
    private val TRANSFER_EVIDENCE_RX = Regex(
        "\\b(self|own\\s*a/?c|own\\s*account|internal\\s*transfer|linked\\s*account|trf\\s*to\\s*self|between\\s*your\\s*accounts|cred\\.?club|cred\\s*pay|cc\\s*bill|cc\\s*payment|credit\\s*card\\s*bill|credit\\s*card\\s*payment|card\\s*payment|card\\s*bill)\\b",
        RegexOption.IGNORE_CASE
    )
    private val EXTERNAL_NON_TRANSFER_RX = Regex(
        "\\b(salary|payroll|freelance|client|landlord|rent|lease|swiggy|zomato|amazon|flipkart|uber|ola|bigbasket|blinkit|zepto|netflix|spotify|airtel|jio|bescom|hospital|pharmacy|apollo|school|college|tuition|tax|gst|dividend)\\b",
        RegexOption.IGNORE_CASE
    )

    private fun hasTransferEvidence(tx: TransactionEntity): Boolean {
        if (tx.isSelfTransfer || tx.transactionType == "TRANSFER" || tx.transactionType == "CC_BILL_PAYMENT") {
            return true
        }
        val text = "${tx.merchant.orEmpty()} ${tx.notes.orEmpty()} ${tx.categoryName.orEmpty()}"
        return TRANSFER_EVIDENCE_RX.containsMatchIn(text)
    }

    private fun isGenericMerchant(raw: String?): Boolean {
        val m = (raw ?: "").trim().lowercase(Locale.US)
        return m.isEmpty() || m == "merchant" || m.contains("bank transaction")
    }

    fun detectTransfer(
        candidate: TransactionEntity,
        existingTxns: List<TransactionEntity>,
        accounts: List<AccountEntity>,
        userId: String
    ): TransferDetectionOutcome? {
        if (candidate.transactionStatus == "FAILED" || candidate.transactionStatus == "REVERSED" || candidate.duplicateStatus == "EXACT_DUPLICATE") return null
        if (candidate.transferStatus == "NOT_A_TRANSFER") return null
        if (candidate.isRefund || candidate.transactionType in listOf("REFUND", "REVERSAL", "INVESTMENT", "LOAN_DISBURSAL", "LOAN_REPAYMENT")) return null

        val oppositeDir = if (candidate.direction == "DEBIT") "CREDIT" else "DEBIT"
        val accountMap = accounts.associateBy { it.id }

        val candidateAccountId = candidate.accountId
        val candRef = candidate.referenceId?.trim()?.uppercase(Locale.US).orEmpty()
        val candEvidence = hasTransferEvidence(candidate)
        val candAccType = candidateAccountId?.let { accountMap[it]?.accountType }

        val matchedPartner = existingTxns
            .filter { partner ->
                if (
                    partner.localId == candidate.localId ||
                    partner.transactionStatus == "FAILED" ||
                    partner.transactionStatus == "REVERSED" ||
                    partner.duplicateStatus == "EXACT_DUPLICATE" ||
                    partner.transferStatus == "NOT_A_TRANSFER" ||
                    partner.isRefund ||
                    partner.transactionType in listOf("REFUND", "REVERSAL", "INVESTMENT", "LOAN_DISBURSAL", "LOAN_REPAYMENT") ||
                    partner.direction != oppositeDir ||
                    MoneyMath.absDiff(partner.amount, candidate.amount) > 0.01 ||
                    abs(partner.transactionDateMs - candidate.transactionDateMs) > TRANSFER_WINDOW_MS ||
                    partner.accountId.isNullOrBlank() ||
                    candidateAccountId.isNullOrBlank() ||
                    partner.accountId == candidateAccountId
                ) {
                    return@filter false
                }

                val partRef = partner.referenceId?.trim()?.uppercase(Locale.US).orEmpty()
                // Audit #5: Reject conflicting non-empty references
                if (candRef.length >= 6 && partRef.length >= 6 && candRef != partRef) {
                    return@filter false
                }

                val refsMatch = candRef.length >= 6 && partRef.length >= 6 && candRef == partRef
                val partAccType = accountMap[partner.accountId]?.accountType
                val involvesCc = candAccType == "CREDIT_CARD" || partAccType == "CREDIT_CARD"
                val partEvidence = hasTransferEvidence(partner)

                if (refsMatch || candEvidence || partEvidence) {
                    return@filter true
                }

                // Tight <= 30 min fallback only for generic un-evidenced self transfers without third-party merchant names
                if (!involvesCc && abs(partner.transactionDateMs - candidate.transactionDateMs) <= TIGHT_GENERIC_WINDOW_MS) {
                    val candText = "${candidate.merchant.orEmpty()} ${candidate.notes.orEmpty()} ${candidate.categoryName.orEmpty()}"
                    val partText = "${partner.merchant.orEmpty()} ${partner.notes.orEmpty()} ${partner.categoryName.orEmpty()}"
                    if (EXTERNAL_NON_TRANSFER_RX.containsMatchIn(candText) || EXTERNAL_NON_TRANSFER_RX.containsMatchIn(partText)) {
                        return@filter false
                    }
                    if (!isGenericMerchant(candidate.merchant) && !isGenericMerchant(partner.merchant) &&
                        !candidate.merchant.equals(partner.merchant, ignoreCase = true)
                    ) {
                        return@filter false
                    }
                    return@filter true
                }

                false
            }
            .sortedWith(
                compareByDescending<TransactionEntity> { partner ->
                    val sameRef = candRef.length >= 6 && partner.referenceId?.trim()?.uppercase(Locale.US) == candRef
                    val sameSelfFlag = candidate.isSelfTransfer || partner.isSelfTransfer
                    when {
                        sameRef -> 3
                        sameSelfFlag -> 2
                        else -> 1
                    }
                }.thenBy { abs(it.transactionDateMs - candidate.transactionDateMs) }
            )
            .firstOrNull()

        if (matchedPartner != null) {
            val debitLeg = if (candidate.direction == "DEBIT") candidate else matchedPartner
            val creditLeg = if (candidate.direction == "CREDIT") candidate else matchedPartner
            val srcAcc = debitLeg.accountId?.let { accountMap[it] }
            val dstAcc = creditLeg.accountId?.let { accountMap[it] }
            val transferType = classifyTransferType(srcAcc, dstAcc, debitLeg.paymentMode)

            val record = TransferRecordEntity(
                id = UUID.randomUUID().toString(),
                userId = userId,
                sourceAccountId = debitLeg.accountId,
                destinationAccountId = creditLeg.accountId,
                debitTransactionId = debitLeg.localId,
                creditTransactionId = creditLeg.localId,
                amount = MoneyMath.round2(candidate.amount),
                transferType = transferType,
                status = "MATCHED_TRANSFER",
                referenceId = debitLeg.referenceId ?: creditLeg.referenceId,
                transferDateMs = minOf(debitLeg.transactionDateMs, creditLeg.transactionDateMs)
            )
            return TransferDetectionOutcome(record, debitLeg.localId, creditLeg.localId)
        }

        if (candidate.isSelfTransfer || candidate.transactionType == "TRANSFER" || candidate.transactionType == "CC_BILL_PAYMENT") {
            val transferType = if (candidate.transactionType == "CC_BILL_PAYMENT") {
                "BANK_TO_CARD"
            } else {
                classifyTransferType(
                    src = candidate.accountId?.let { accountMap[it] },
                    dst = null,
                    paymentMode = candidate.paymentMode
                )
            }
            val record = TransferRecordEntity(
                id = UUID.randomUUID().toString(),
                userId = userId,
                sourceAccountId = if (candidate.direction == "DEBIT") candidate.accountId else null,
                destinationAccountId = if (candidate.direction == "CREDIT") candidate.accountId else null,
                debitTransactionId = if (candidate.direction == "DEBIT") candidate.localId else null,
                creditTransactionId = if (candidate.direction == "CREDIT") candidate.localId else null,
                amount = MoneyMath.round2(candidate.amount),
                transferType = transferType,
                status = "UNMATCHED_TRANSFER",
                referenceId = candidate.referenceId,
                transferDateMs = candidate.transactionDateMs
            )
            return TransferDetectionOutcome(
                transferRecord = record,
                debitTransactionId = record.debitTransactionId,
                creditTransactionId = record.creditTransactionId
            )
        }

        return null
    }

    private fun classifyTransferType(
        src: AccountEntity?,
        dst: AccountEntity?,
        paymentMode: String
    ): String {
        val mode = paymentMode.uppercase(Locale.US)
        return when {
            dst?.accountType == "CREDIT_CARD" -> "BANK_TO_CARD"
            src?.accountType == "SAVINGS" && dst?.accountType == "WALLET" -> "BANK_TO_WALLET"
            src?.accountType == "WALLET" && dst?.accountType == "SAVINGS" -> "WALLET_TO_BANK"
            mode in listOf("NEFT", "IMPS", "RTGS") -> "NEFT_IMPS_RTGS_SELF"
            mode == "UPI" -> "UPI_SELF"
            else -> "BANK_TO_BANK"
        }
    }
}
