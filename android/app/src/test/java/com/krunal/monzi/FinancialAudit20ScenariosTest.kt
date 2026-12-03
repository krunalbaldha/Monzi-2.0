package com.krunal.monzi

import com.krunal.monzi.data.AccountBalanceSnapshotEntity
import com.krunal.monzi.data.AccountEntity
import com.krunal.monzi.data.AnalyticsPeriod
import com.krunal.monzi.data.BudgetEntity
import com.krunal.monzi.data.CreditCardPaymentEntity
import com.krunal.monzi.data.CreditCardStatementEntity
import com.krunal.monzi.data.FinanceAnalyticsEngine
import com.krunal.monzi.data.TransactionEntity
import com.krunal.monzi.data.engines.BudgetAndCardEngine
import com.krunal.monzi.data.engines.DuplicateDetector
import com.krunal.monzi.data.engines.ReconciliationEngine
import com.krunal.monzi.data.engines.RefundDetector
import com.krunal.monzi.data.engines.TransferDetector
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class FinancialAudit20ScenariosTest {

    private fun ms(iso: String): Long = Instant.parse(iso).toEpochMilli()

    private fun makeAcc(
        id: String,
        bankName: String,
        mask: String = "XX0000",
        type: String = "SAVINGS",
        openingBalance: Double = 0.0
    ) = AccountEntity(
        id = id,
        userId = "u1",
        bankName = bankName,
        accountNumberMask = mask,
        accountType = type,
        openingBalance = openingBalance,
        currentBalance = openingBalance
    )

    private fun makeTx(
        id: String,
        accountId: String,
        amount: Double,
        direction: String,
        type: String,
        merchant: String? = "Merchant",
        categoryName: String? = null,
        referenceId: String? = null,
        linkedTransactionId: String? = null,
        targetCardMask: String? = null,
        transactionStatus: String = "COMPLETED",
        duplicateStatus: String = "UNIQUE",
        dateIso: String = "2026-11-15T10:00:00Z",
        createdAtMs: Long = ms(dateIso)
    ) = TransactionEntity(
        localId = id,
        userId = "u1",
        accountId = accountId,
        smsFingerprint = "fp-$id",
        amount = amount,
        direction = direction,
        transactionType = type,
        merchant = merchant,
        categoryName = categoryName,
        referenceId = referenceId,
        linkedTransactionId = linkedTransactionId,
        targetCardMask = targetCardMask,
        isSelfTransfer = type == "TRANSFER" || type == "CC_BILL_PAYMENT",
        isRefund = type == "REFUND" || type == "REVERSAL",
        isExcludedFromTotals = type == "TRANSFER" || type == "CC_BILL_PAYMENT",
        transactionStatus = transactionStatus,
        duplicateStatus = duplicateStatus,
        transactionDateIso = dateIso,
        transactionDateMs = ms(dateIso),
        createdAt = createdAtMs
    )

    private val reportNow = ms("2026-11-20T12:00:00Z")

    @Test
    fun `Audit S01 - Salary credit 50000`() {
        val sbi = makeAcc("s01-sbi", "SBI", "XX1001", openingBalance = 5000.0)
        val sal = makeTx("s01-tx1", sbi.id, 50000.0, "CREDIT", "INCOME", "ACME Corp Salary", "Salary")
        val stats = FinanceAnalyticsEngine.computeDashboardStats(listOf(sbi), listOf(sal), reportNow)
        assertEquals(50000.0, stats.monthlyIncome, 0.01)
        assertEquals(0.0, stats.monthlyExpense, 0.01)
        assertEquals(55000.0, stats.totalAssets, 0.01)
    }

    @Test
    fun `Audit S02 - Transfer 10000 excluded and unrelated Freelance plus Landlord NOT paired`() {
        val hdfc = makeAcc("s02-hdfc", "HDFC Bank", "XX1111", openingBalance = 30000.0)
        val sbi = makeAcc("s02-sbi", "SBI", "XX2222", openingBalance = 10000.0)

        val trfOut = makeTx("s02-trf-d", hdfc.id, 10000.0, "DEBIT", "TRANSFER", referenceId = "TRF998877", dateIso = "2026-11-10T10:00:00Z")
        val trfIn = makeTx("s02-trf-c", sbi.id, 10000.0, "CREDIT", "TRANSFER", referenceId = "TRF998877", linkedTransactionId = trfOut.localId, dateIso = "2026-11-10T10:01:00Z")
        val freelance = makeTx("s02-inc", hdfc.id, 10000.0, "CREDIT", "INCOME", merchant = "Freelance Client", referenceId = "UTR_INC_1", dateIso = "2026-11-12T09:00:00Z")
        val rent = makeTx("s02-exp", sbi.id, 10000.0, "DEBIT", "EXPENSE", merchant = "Landlord Rent", referenceId = "UTR_EXP_2", dateIso = "2026-11-12T18:00:00Z")

        val noFalsePair = TransferDetector.detectTransfer(rent, listOf(freelance), listOf(hdfc, sbi), "u1")
        assertNull(noFalsePair)

        val stats = FinanceAnalyticsEngine.computeDashboardStats(listOf(hdfc, sbi), listOf(trfOut, trfIn, freelance, rent), reportNow)
        assertEquals(10000.0, stats.monthlyIncome, 0.01)
        assertEquals(10000.0, stats.monthlyExpense, 0.01)
        assertEquals(40000.0, stats.netWorth, 0.01)
    }

    @Test
    fun `Audit S03 - Standard purchase 5000`() {
        val hdfc = makeAcc("s03-hdfc", "HDFC Bank", "XX1111", openingBalance = 20000.0)
        val buy = makeTx("s03-tx1", hdfc.id, 5000.0, "DEBIT", "EXPENSE", "Amazon", "Shopping")
        val stats = FinanceAnalyticsEngine.computeDashboardStats(listOf(hdfc), listOf(buy), reportNow)
        assertEquals(5000.0, stats.monthlyExpense, 0.01)
        assertEquals(15000.0, stats.totalAssets, 0.01)
    }

    @Test
    fun `Audit S04 and S16 - Purchase 5000 plus unlinked partial refund 2000 reduces Shopping and net to 3000`() {
        val hdfc = makeAcc("s04-hdfc", "HDFC Bank", "XX1111", openingBalance = 20000.0)
        val buy = makeTx("s04-buy", hdfc.id, 5000.0, "DEBIT", "EXPENSE", "Amazon India", "Shopping", dateIso = "2026-11-10T10:00:00Z")
        val partialRef = makeTx("s04-ref", hdfc.id, 2000.0, "CREDIT", "REFUND", "Amazon India Refund", "Refund", dateIso = "2026-11-12T10:00:00Z")

        val stats = FinanceAnalyticsEngine.computeDashboardStats(listOf(hdfc), listOf(buy, partialRef), reportNow)
        assertEquals(3000.0, stats.monthlyExpense, 0.01)
        assertEquals(2000.0, stats.refundsTotal, 0.01)
        assertEquals(3000.0, stats.categoryBreakdown.first { it.name == "Shopping" }.amount, 0.01)
        assertEquals(17000.0, stats.totalAssets, 0.01)
    }

    @Test
    fun `Audit S05 - Full refund 5000 nets 0 and blocks duplicate excess refund deduction`() {
        val hdfc = makeAcc("s05-hdfc", "HDFC Bank", "XX1111", openingBalance = 20000.0)
        val buy = makeTx("s05-buy", hdfc.id, 5000.0, "DEBIT", "EXPENSE", "Flipkart", "Shopping", dateIso = "2026-11-10T10:00:00Z")
        val ref1 = makeTx("s05-ref1", hdfc.id, 5000.0, "CREDIT", "REFUND", "Flipkart Refund", linkedTransactionId = buy.localId, dateIso = "2026-11-11T10:00:00Z")
        val ref2 = makeTx("s05-ref2", hdfc.id, 2000.0, "CREDIT", "REFUND", "Flipkart Extra Refund", linkedTransactionId = buy.localId, dateIso = "2026-11-12T10:00:00Z")

        val firstOutcome = RefundDetector.detectRefund(ref1, listOf(buy), "u1")!!
        val secondOutcome = RefundDetector.detectRefund(ref2, listOf(buy, ref1), "u1", listOf(firstOutcome.refundRecord))!!
        assertNull(secondOutcome.matchedOriginalTransaction)
        assertEquals("UNMATCHED_REFUND", secondOutcome.refundRecord.status)

        val stats = FinanceAnalyticsEngine.computeDashboardStats(listOf(hdfc), listOf(buy, ref1, ref2), reportNow)
        assertEquals(0.0, stats.monthlyExpense, 0.01)
        assertEquals(5000.0, stats.refundsTotal, 0.01)
        assertEquals(2000.0, stats.unmatchedRefundsTotal, 0.01)
    }

    @Test
    fun `Audit S06 - CC purchase 10000 plus payment 10000 counted once`() {
        val bank = makeAcc("s06-bank", "HDFC Bank", "XX1111", "SAVINGS", 50000.0)
        val cc = makeAcc("s06-cc", "HDFC Bank", "XX9001", "CREDIT_CARD", 0.0)
        val spend = makeTx("s06-spend", cc.id, 10000.0, "DEBIT", "CC_PURCHASE", "Croma", dateIso = "2026-11-05T10:00:00Z")
        val payD = makeTx("s06-pay-d", bank.id, 10000.0, "DEBIT", "CC_BILL_PAYMENT", targetCardMask = "XX9001", dateIso = "2026-11-15T10:00:00Z")
        val payC = makeTx("s06-pay-c", cc.id, 10000.0, "CREDIT", "CC_BILL_PAYMENT", linkedTransactionId = payD.localId, dateIso = "2026-11-15T10:01:00Z")

        val stats = FinanceAnalyticsEngine.computeDashboardStats(listOf(bank, cc), listOf(spend, payD, payC), reportNow)
        assertEquals(10000.0, stats.monthlyExpense, 0.01)
        assertEquals(0.0, stats.unmatchedCcPaymentsTotal, 0.01)
        assertEquals(0.0, stats.totalLiabilities, 0.01)
        assertEquals(40000.0, stats.netWorth, 0.01)
    }

    @Test
    fun `Audit S07 - Opening CC debt 10000 plus payment 10000 settles opening debt without current expense`() {
        val bank = makeAcc("s07-bank", "HDFC Bank", "XX1111", "SAVINGS", 50000.0)
        val cc = makeAcc("s07-cc", "HDFC Bank", "XX9001", "CREDIT_CARD", 10000.0)
        val pay = makeTx("s07-pay", bank.id, 10000.0, "DEBIT", "CC_BILL_PAYMENT", targetCardMask = "XX9001", dateIso = "2026-11-15T10:00:00Z")

        val stats = FinanceAnalyticsEngine.computeDashboardStats(listOf(bank, cc), listOf(pay), reportNow)
        assertEquals(0.0, stats.monthlyExpense, 0.01)
        assertEquals(10000.0, stats.openingDebtSettledTotal, 0.01)
        assertEquals(0.0, stats.unmatchedCcPaymentsTotal, 0.01)
    }

    @Test
    fun `Audit S08 - Two cards separate payments never cross-consume pools`() {
        val bank = makeAcc("s08-bank", "ICICI Bank", "XX1111", "SAVINGS", 50000.0)
        val cardA = makeAcc("s08-cca", "HDFC Bank", "XX1111", "CREDIT_CARD", 0.0)
        val cardB = makeAcc("s08-ccb", "Axis Bank", "XX2222", "CREDIT_CARD", 0.0)

        val spendA = makeTx("s08-spend-a", cardA.id, 10000.0, "DEBIT", "CC_PURCHASE", "Apple Store", dateIso = "2026-11-05T10:00:00Z")
        val payB = makeTx("s08-pay-b", bank.id, 5000.0, "DEBIT", "CC_BILL_PAYMENT", "Axis Card XX2222 Payment", targetCardMask = "XX2222", dateIso = "2026-11-15T10:00:00Z")

        val stats = FinanceAnalyticsEngine.computeDashboardStats(listOf(bank, cardA, cardB), listOf(spendA, payB), reportNow)
        assertEquals(10000.0, stats.monthlyExpense, 0.01)
        assertEquals(5000.0, stats.unmatchedCcPaymentsTotal, 0.01)
        val allocB = FinanceAnalyticsEngine.computeCcPaymentAllocations(listOf(bank, cardA, cardB), listOf(spendA, payB))[payB.localId]!!
        assertEquals(5000.0, allocB.unmatchedAmount, 0.01)
        assertEquals(cardB.id, allocB.targetCardId)
    }

    @Test
    fun `Audit S09 S14 S15 - Cashback Loan Disbursal and Investment excluded from Income and Consumption Expenses`() {
        val bank = makeAcc("s09-bank", "HDFC Bank", "XX1111", "SAVINGS", 20000.0)
        val cbParsed = BankSmsParser.inspect("HDFCBK", "Rs.500.00 cashback credited to HDFC Bank A/c XX1111 Ref 111222 on 10-11-26.")
        assertEquals("CASHBACK", cbParsed.parsed?.transactionType)
        val loanParsed = BankSmsParser.inspect("HDFCBK", "HDFC Bank: Personal Loan amount Rs.1,00,000.00 credited to A/c XX1111 Ref 333444 on 11-11-26.")
        assertEquals("LOAN_DISBURSAL", loanParsed.parsed?.transactionType)
        val invParsed = BankSmsParser.inspect("HDFCBK", "Rs.10,000.00 debited from A/c XX1111 to Zerodha Broking via UPI Ref 555666 on 12-11-26.")
        assertEquals("INVESTMENT", invParsed.parsed?.transactionType)

        val cbTx = makeTx("s09-cb", bank.id, 500.0, "CREDIT", "CASHBACK", "Cashback Reward")
        val loanTx = makeTx("s14-loan", bank.id, 100000.0, "CREDIT", "LOAN_DISBURSAL", "HDFC Personal Loan")
        val invTx = makeTx("s15-inv", bank.id, 10000.0, "DEBIT", "INVESTMENT", "Zerodha SIP")

        val stats = FinanceAnalyticsEngine.computeDashboardStats(listOf(bank), listOf(cbTx, loanTx, invTx), reportNow)
        assertEquals(0.0, stats.monthlyIncome, 0.01)
        assertEquals(0.0, stats.monthlyExpense, 0.01)
        assertEquals(500.0, stats.cashbackTotal, 0.01)
        assertEquals(100000.0, stats.loanCreditsTotal, 0.01)
        assertEquals(10000.0, stats.investmentsTotal, 0.01)
        assertEquals(110500.0, stats.totalAssets, 0.01)
    }

    @Test
    fun `Audit S10 S11 S12 - Failed Duplicate and Rapid same-hour non-ref purchases`() {
        val bank = makeAcc("s10-bank", "HDFC Bank", "XX1111", "SAVINGS", 5000.0)
        val failed = makeTx("s10-f", bank.id, 2000.0, "DEBIT", "EXPENSE", transactionStatus = "FAILED")
        val ok2k = makeTx("s11-ok", bank.id, 2000.0, "DEBIT", "EXPENSE")
        val dup2k = makeTx("s11-dup", bank.id, 2000.0, "DEBIT", "EXPENSE", duplicateStatus = "EXACT_DUPLICATE")

        val p1 = ParsedSms(
            amount = 500.0, direction = "DEBIT", bankName = "HDFC Bank", accountMask = "XX1111",
            merchant = "Starbucks", referenceId = null, paymentMode = "UPI", parsedAvailableBalance = null,
            transactionDateIso = "2026-11-15T10:05:00Z", transactionDateMs = ms("2026-11-15T10:05:00Z"),
            transactionType = "EXPENSE", transactionCategory = "Food & Dining",
            isSelfTransfer = false, isRefund = false, isCashback = false, isExcludedFromTotals = false,
            timestamp = ms("2026-11-15T10:05:00Z")
        )
        val p2 = p1.copy(transactionDateIso = "2026-11-15T10:25:00Z", transactionDateMs = ms("2026-11-15T10:25:00Z"), timestamp = ms("2026-11-15T10:25:00Z"))
        val fp1 = BankSmsParser.computeFingerprint(p1)
        val fp2 = BankSmsParser.computeFingerprint(p2)
        assertNotEquals(fp1, fp2)

        // Distinct non-empty refs never trigger false POSSIBLE_DUPLICATE
        val rA = makeTx("s12-ra", bank.id, 500.0, "DEBIT", "EXPENSE", "Starbucks", referenceId = "REF111222", dateIso = "2026-11-15T10:05:00Z")
        val rB = makeTx("s12-rb", bank.id, 500.0, "DEBIT", "EXPENSE", "Starbucks", referenceId = "REF333444", dateIso = "2026-11-15T10:07:00Z")
        assertEquals("UNIQUE", DuplicateDetector.evaluateDuplicate(rB, listOf(rA)).status)

        val stats = FinanceAnalyticsEngine.computeDashboardStats(listOf(bank), listOf(failed, ok2k, dup2k, rA, rB), reportNow)
        assertEquals(3000.0, stats.monthlyExpense, 0.01)
        assertEquals(2000.0, stats.totalAssets, 0.01)
    }

    @Test
    fun `Audit S13 - Snapshot 50000 discrepancy and same-ms deterministic anchor ordering`() {
        val bank = makeAcc("s13-bank", "HDFC Bank", "XX1111", "SAVINGS", 55000.0)
        val anchorTx = makeTx("s13-anchor", bank.id, 0.0, "CREDIT", "INCOME", dateIso = "2026-11-15T10:00:00Z", createdAtMs = ms("2026-11-15T10:00:01Z"))
        val postSameMs = makeTx("s13-post", bank.id, 500.0, "DEBIT", "EXPENSE", dateIso = "2026-11-15T10:00:00Z", createdAtMs = ms("2026-11-15T10:00:05Z"))
        val snap = AccountBalanceSnapshotEntity("s13-snap", "u1", bank.id, 50000.0, 55000.0, -5000.0, anchorTx.localId, ms("2026-11-15T10:00:00Z"))

        val rec = ReconciliationEngine.reconcileAccountLedger(bank, listOf(postSameMs, anchorTx), emptyList(), listOf(snap))
        assertEquals(49500.0, rec.closingBalance, 0.01)
        assertEquals(54500.0, rec.calculatedBalance, 0.01)
        assertEquals(-5000.0, rec.discrepancyAmount, 0.01)
        assertEquals("DISCREPANCY_DETECTED", rec.reconciliationStatus)
        assertEquals("INCOMPLETE_HISTORY", rec.ledgerCompleteness)
    }

    @Test
    fun `Audit S17 and S18 - Unmatched CC payment flagged separately and zero prior period returns NEW`() {
        val bank = makeAcc("s17-bank", "SBI", "XX1111", "SAVINGS", 20000.0)
        val ccPay = makeTx("s17-pay", bank.id, 5000.0, "DEBIT", "CC_BILL_PAYMENT", dateIso = "2026-11-15T10:00:00Z")
        val exp = makeTx("s18-exp", bank.id, 1200.0, "DEBIT", "EXPENSE", dateIso = "2026-11-16T10:00:00Z")

        val stats = FinanceAnalyticsEngine.computeDashboardStats(listOf(bank), listOf(ccPay, exp), reportNow)
        assertEquals(1200.0, stats.monthlyExpense, 0.01)
        assertEquals(5000.0, stats.unmatchedCcPaymentsTotal, 0.01)
        assertNull(stats.monthlyExpenseChangePct)
        assertEquals("NEW", stats.monthlyExpenseComparisonStatus)
        assertEquals("NO_BASELINE", stats.monthlyIncomeComparisonStatus)

        val analytics = FinanceAnalyticsEngine.computePeriodAnalytics(AnalyticsPeriod.THIS_MONTH, listOf(bank), listOf(ccPay, exp), nowMs = reportNow)
        assertEquals(1200.0, analytics.totalExpense, 0.01)
        assertNull(analytics.expenseChangePct)
        assertEquals("NEW", analytics.expenseComparisonStatus)
    }

    @Test
    fun `Audit S19 and Budget Rules - Multiple payments settle statement plus EOD IST due date plus 0-limit budget`() {
        val cc = makeAcc("s19-cc", "HDFC Bank", "XX9001", "CREDIT_CARD", 10000.0)
        val stmt = CreditCardStatementEntity(
            id = "st-1", userId = "u1", accountId = cc.id,
            statementPeriod = "2026-11", statementDateMs = ms("2026-11-01T10:00:00Z"),
            totalDue = 10000.0, minimumDue = 1000.0,
            dueDateMs = ms("2026-11-25T10:00:00Z"), // 15:30 IST
            paidAmount = 0.0, paymentStatus = "DUE"
        )
        val pay1 = CreditCardPaymentEntity("p1", "u1", cc.id, "bank", stmt.id, null, 4000.0, ms("2026-11-10T10:00:00Z"))
        val pay2 = CreditCardPaymentEntity("p2", "u1", cc.id, "bank", stmt.id, null, 6000.0, ms("2026-11-20T10:00:00Z"))

        // Partial at 18:00 IST on due date (2026-11-25T12:30:00Z): still PARTIALLY_PAID, NOT OVERDUE!
        val midSummaries = BudgetAndCardEngine.buildCreditCardSummaries(
            accounts = listOf(cc), transactions = emptyList(), statements = listOf(stmt),
            payments = listOf(pay1), adjustments = emptyList(),
            nowMs = ms("2026-11-25T12:30:00Z")
        )
        assertEquals("PARTIALLY_PAID", midSummaries[0].statementStatus)
        assertEquals(6000.0, midSummaries[0].totalDueRemaining, 0.01)

        val paidSummaries = BudgetAndCardEngine.buildCreditCardSummaries(
            accounts = listOf(cc), transactions = emptyList(), statements = listOf(stmt),
            payments = listOf(pay1, pay2), adjustments = emptyList(),
            nowMs = ms("2026-11-26T00:00:00Z")
        )
        assertEquals("PAID", paidSummaries[0].statementStatus)
        assertEquals(0.0, paidSummaries[0].totalDueRemaining, 0.01)

        val zeroBudget = BudgetEntity(
            id = "b0",
            userId = "u1",
            name = "Zero Cap",
            categoryId = "c1",
            categoryName = "Shopping",
            monthlyLimit = 0.0,
            startMonth = "2026-11"
        )
        val bEval = BudgetAndCardEngine.evaluateBudgets(
            budgets = listOf(zeroBudget),
            transactions = listOf(makeTx("btx", "bank", 3000.0, "DEBIT", "EXPENSE", categoryName = "Shopping")),
            refunds = emptyList(), existingAlerts = emptyList(), monthKey = "2026-11", nowMs = reportNow
        )
        assertEquals("UNCONFIGURED", bEval.summaries[0].healthStatus)
        assertEquals(0.0, bEval.summaries[0].utilizationPercent, 0.01)
    }

    @Test
    fun `Audit S20 and Overdraft Net Worth - Late historical SMS recalculates closing balance accurately`() {
        val bank = makeAcc("s20-bank", "HDFC Bank", "XX1111", "SAVINGS", 10000.0)
        val laterTx = makeTx("s20-t2", bank.id, 5000.0, "DEBIT", "EXPENSE", dateIso = "2026-11-10T10:00:00Z")
        val lateHist = makeTx("s20-t1", bank.id, 7000.0, "DEBIT", "EXPENSE", dateIso = "2026-11-05T10:00:00Z")

        val rec = ReconciliationEngine.reconcileAccountLedger(bank, listOf(laterTx, lateHist), emptyList(), emptyList())
        assertEquals(-2000.0, rec.closingBalance, 0.01)

        val stats = FinanceAnalyticsEngine.computeDashboardStats(listOf(bank), listOf(laterTx, lateHist), reportNow)
        assertEquals(0.0, stats.totalAssets, 0.01)
        assertEquals(2000.0, stats.totalLiabilities, 0.01)
        assertEquals(-2000.0, stats.netWorth, 0.01)
    }

    @Test
    fun `Audit S21 - SMS Balances Limits Refs and LPA promos never inflate transaction amount to Lakhs`() {
        val s1 = BankSmsParser.inspect("HDFCBK", "500.00 debited from A/c XX1234 on 01-12-26 to Zomato. Avl Bal Rs. 2,50,000.00")
        assertEquals("VALID", s1.status)
        assertEquals(500.0, s1.parsed!!.amount, 0.01)
        assertEquals(250000.0, s1.parsed!!.parsedAvailableBalance!!, 0.01)

        val s2 = BankSmsParser.inspect("HDFCBK", "Dear Customer, Txn of 1,200 done on Credit Card XX8821 at Amazon. Avl Lmt Rs. 4,50,000.00")
        assertEquals("VALID", s2.status)
        assertEquals(1200.0, s2.parsed!!.amount, 0.01)
        assertEquals(450000.0, s2.parsed!!.parsedAvailableBalance!!, 0.01)

        val s3 = BankSmsParser.inspect("SBIINB", "A/c XX1234 has Avl Bal Rs. 3,40,000.00 after payment of 450.00 debited via UPI")
        assertEquals("VALID", s3.status)
        assertEquals(450.0, s3.parsed!!.amount, 0.01)
        assertEquals(340000.0, s3.parsed!!.parsedAvailableBalance!!, 0.01)

        val s4 = BankSmsParser.inspect("ICICIB", "A/c XX1234 debited via Ref 412345678901 for 500 paid to Swiggy. Avl Bal INR 1,20,000")
        assertEquals("VALID", s4.status)
        assertEquals(500.0, s4.parsed!!.amount, 0.01)
        assertEquals(120000.0, s4.parsed!!.parsedAvailableBalance!!, 0.01)

        val s5 = BankSmsParser.inspect("AXISBK", "Alert: A/c 50100123 credited by INR 500 on 01-12-26")
        assertEquals("VALID", s5.status)
        assertEquals(500.0, s5.parsed!!.amount, 0.01)

        val promoLpa = BankSmsParser.inspect("LOANBK", "Congrats! Salary package 12 LPA eligible for Personal Loan up to Rs. 5,00,000 credited in 5 mins")
        assertEquals("IGNORED", promoLpa.status)

        val limitInc = BankSmsParser.inspect("HDFCBK", "Your HDFC Credit Card limit has been increased to Rs. 5,00,000 and spent Rs 0")
        assertEquals("IGNORED", limitInc.status)

        val mandateCap = BankSmsParser.inspect("HDFCBK", "UPI Mandate for max limit up to Rs. 1,00,000 approved for Netflix")
        assertEquals("IGNORED", mandateCap.status)
    }
}
