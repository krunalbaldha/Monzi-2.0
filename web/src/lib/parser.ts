import type { ParsedTransaction } from '@/lib/types';

/**
 * Production-Grade Intelligent Parser for Indian Financial Bank SMS messages.
 * Handles 30+ Indian banks, UPI services, and card providers:
 * HDFC, ICICI, SBI, Axis, Kotak, PNB, BoB, IndusInd, Yes Bank, Federal,
 * Canara, Union, Indian Bank, Central Bank, IDFC First, AU Small Finance,
 * RBL, StanChart, HSBC, Citibank, BOI, IOB, UCO, Bandhan, Karnataka,
 * South Indian Bank, DBS, Amex, OneCard, PhonePe, GPay, Paytm, Amazon Pay.
 */

export type { ParsedTransaction } from '@/lib/types';

export interface SmsInspectionResult {
  parsed: ParsedTransaction | null;
  status: 'VALID' | 'IGNORED' | 'FAILED';
  reason?: string;
}

const MONTH_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function buildIsoFromParts(
  year: number,
  month: number,
  day: number,
  hour = 12,
  minute = 0,
  second = 0
): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    hour = 12;
    minute = 0;
    second = 0;
  }

  const fullYear = year < 100 ? 2000 + year : year;
  if (fullYear < 2000 || fullYear > 2100) return null;

  const pad = (n: number) => String(n).padStart(2, '0');
  const isoCandidate = `${fullYear}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}+05:30`;
  const d = new Date(isoCandidate);
  if (isNaN(d.getTime())) return null;

  // Verify calendar rollover did not happen (e.g. Feb 31)
  const istCheck = new Date(d.getTime() + 5.5 * 60 * 60 * 1000);
  if (istCheck.getUTCMonth() + 1 !== month || istCheck.getUTCDate() !== day) {
    return null;
  }
  return d.toISOString();
}

/**
 * Extracts explicit transaction date (and optional time) from an Indian bank SMS body.
 * Supports formats like 25-Nov-26, 25 Nov 2026, 25/11/2026, 25-11-26, 2026-11-25.
 */
export function extractTransactionDate(text: string, fallbackDate?: string | Date): string {
  const clean = text.replace(/[\r\n]+/g, ' ').trim();

  let hour = 12;
  let minute = 0;
  let second = 0;
  let hasExplicitTime = false;

  const timeMatch = clean.match(/\b(?:at\s+)?([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?(?:\s*(AM|PM))?\b/i);
  if (timeMatch) {
    let h = parseInt(timeMatch[1], 10);
    const m = parseInt(timeMatch[2], 10);
    const s = timeMatch[3] ? parseInt(timeMatch[3], 10) : 0;
    const ampm = timeMatch[4]?.toUpperCase();
    if (ampm === 'PM' && h < 12) h += 12;
    if (ampm === 'AM' && h === 12) h = 0;
    hour = h;
    minute = m;
    second = s;
    hasExplicitTime = true;
  }

  // If no explicit time in SMS, reuse time from fallbackTimestamp if available
  const fallbackObj = fallbackDate ? new Date(fallbackDate) : null;
  if (!hasExplicitTime && fallbackObj && !isNaN(fallbackObj.getTime())) {
    const istFallback = new Date(fallbackObj.getTime() + 5.5 * 60 * 60 * 1000);
    hour = istFallback.getUTCHours();
    minute = istFallback.getUTCMinutes();
    second = istFallback.getUTCSeconds();
  }

  // 1. DD-MMM-YY or DD MMM YYYY (e.g. 25-Nov-26, 25 Nov 2026, 05-Jan-2025)
  const dmyAlpha = clean.match(
    /\b(\d{1,2})[\s\-\/](Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t|tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)[,\s\-\/]+(\d{2,4})\b/i
  );
  if (dmyAlpha) {
    const day = parseInt(dmyAlpha[1], 10);
    const month = MONTH_MAP[dmyAlpha[2].toLowerCase()];
    const year = parseInt(dmyAlpha[3], 10);
    if (month) {
      const iso = buildIsoFromParts(year, month, day, hour, minute, second);
      if (iso) return iso;
    }
  }

  // 2. YYYY-MM-DD or YYYY/MM/DD
  const ymdNumeric = clean.match(/\b(20\d{2})[\-\/](\d{1,2})[\-\/](\d{1,2})\b/);
  if (ymdNumeric) {
    const year = parseInt(ymdNumeric[1], 10);
    const month = parseInt(ymdNumeric[2], 10);
    const day = parseInt(ymdNumeric[3], 10);
    const iso = buildIsoFromParts(year, month, day, hour, minute, second);
    if (iso) return iso;
  }

  // 3. DD/MM/YYYY or DD-MM-YYYY or DD-MM-YY or DD.MM.YYYY (Indian convention: DD first)
  const dmyNumeric = clean.match(/\b(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{2,4})\b/);
  if (dmyNumeric) {
    const day = parseInt(dmyNumeric[1], 10);
    const month = parseInt(dmyNumeric[2], 10);
    const year = parseInt(dmyNumeric[3], 10);
    const iso = buildIsoFromParts(year, month, day, hour, minute, second);
    if (iso) return iso;
  }

  if (fallbackObj && !isNaN(fallbackObj.getTime())) {
    return fallbackObj.toISOString();
  }
  return new Date().toISOString();
}

/**
 * Maps merchant name / description to a category string.
 */
export function classifyMerchant(merchant: string, description: string = ''): string {
  const haystack = `${merchant} ${description}`.toLowerCase();

  if (
    /swiggy|zomato|dunzo|mcdonald|kfc|dominos|domino|starbucks|burger king|pizzahut|fassos|barbeque|cafe|restaurant|biryani|chai|food|eatclub|haldiram/.test(
      haystack
    )
  ) {
    return 'Food & Dining';
  }

  if (/amazon|flipkart|myntra|ajio|nykaa|meesho|snapdeal|shopclues|tatacliq|bewakoof|croma|reliance digital/.test(haystack)) {
    return 'Shopping';
  }

  if (
    /uber|ola|rapido|irctc|makemytrip|redbus|hpcl|bpcl|indianoil|hp petrol|petrol|fuel|diesel|fastag|indigo|spicejet|goair|vistara|air india|abhibus|yatra|metro/.test(
      haystack
    )
  ) {
    return 'Travel & Transport';
  }

  if (
    /bsnl|jio|airtel|vodafone|\bvi\b|idea|electricity|bescom|mseb|tata power|cesc|adani electricity|wesco|nesco|gas|water bill|postpaid|broadband|internet|recharge|dth/.test(
      haystack
    )
  ) {
    return 'Bills & Utilities';
  }

  if (/netflix|spotify|hotstar|disney|prime video|youtube|zee5|sonyliv|apple music|gaana|wynk|bookmyshow/.test(haystack)) {
    return 'Entertainment & Subscriptions';
  }

  if (/pharmacy|medplus|apollo|practo|1mg|netmeds|hospital|clinic|health|doctor|diagnostic|lab test|lybrate|pharmeasy/.test(haystack)) {
    return 'Healthcare & Medical';
  }

  if (
    /zerodha|groww|upstox|mutual fund|\bmf\b|\bsip\b|\bnps\b|stock|shares|icicidirect|hdfc securities|kotak securities|motilal|angel broking|smallcase|kuvera/.test(
      haystack
    )
  ) {
    return 'Investments';
  }

  if (
    /bigbasket|blinkit|zepto|instamart|grofers|dmart|jiomart|reliance fresh|more supermarket|nature basket|supermarket|grocery|vegetables|fruits/.test(
      haystack
    )
  ) {
    return 'Groceries';
  }

  if (/salary|payroll|ctc|wages|stipend/.test(haystack)) {
    return 'Salary';
  }

  if (/\bemi\b|loan emi|equated monthly|home loan|car loan|personal loan/.test(haystack)) {
    return 'Bills & Utilities';
  }

  if (/refund|reversal|returned|cashback|reward credited/.test(haystack)) {
    return 'Other Income';
  }

  return 'Other';
}

export function identifyIndianBank(text: string, sender: string = ''): string {
  const combined = `${sender} ${text}`.toUpperCase();

  if (combined.includes('HDFC')) return 'HDFC Bank';
  if (combined.includes('ICICI')) return 'ICICI Bank';
  if (combined.includes('SBI') || combined.includes('STATE BANK')) return 'State Bank of India';
  if (combined.includes('AXIS')) return 'Axis Bank';
  if (combined.includes('KOTAK')) return 'Kotak Bank';
  if (combined.includes('PNB') || combined.includes('PUNJAB NATIONAL')) return 'Punjab National Bank';
  if (combined.includes('BOB') || combined.includes('BANK OF BARODA')) return 'Bank of Baroda';
  if (combined.includes('INDUSIND') || combined.includes('INDUSB')) return 'IndusInd Bank';
  if (combined.includes('YESBANK') || combined.includes('YES BANK') || combined.includes('YESBNK')) return 'Yes Bank';
  if (combined.includes('FEDERAL') || combined.includes('FEDFIN') || combined.includes('FEDBNK')) return 'Federal Bank';
  if (combined.includes('CANARA') || combined.includes('CANBNK')) return 'Canara Bank';
  if (combined.includes('UNION BANK') || combined.includes('UNIONBANK') || combined.includes('UNIONB')) return 'Union Bank of India';
  if (combined.includes('INDIAN BANK') || combined.includes('INDIANBANK')) return 'Indian Bank';
  if (combined.includes('CENTRAL BANK') || combined.includes('CENTBANK')) return 'Central Bank of India';
  if (combined.includes('IDFC') || combined.includes('IDFCFB')) return 'IDFC First Bank';
  if (combined.includes('AU SMALL') || combined.includes('AUBANK') || combined.includes('AU BANK')) return 'AU Small Finance Bank';
  if (combined.includes('RBL') || combined.includes('RBLBNK')) return 'RBL Bank';
  if (combined.includes('STANDARD CHARTERED') || combined.includes('SCBANK') || combined.includes('SCBL')) return 'Standard Chartered';
  if (combined.includes('HSBC')) return 'HSBC';
  if (combined.includes('CITI')) return 'Citibank India';
  if (combined.includes('BANK OF INDIA') || combined.includes('BOIIND')) return 'Bank of India';
  if (combined.includes('INDIAN OVERSEAS') || combined.includes('IOB')) return 'Indian Overseas Bank';
  if (combined.includes('UCO BANK') || combined.includes('UCOBNK')) return 'UCO Bank';
  if (combined.includes('BANDHAN')) return 'Bandhan Bank';
  if (combined.includes('KARNATAKA BANK') || combined.includes('KTKBNK')) return 'Karnataka Bank';
  if (combined.includes('SOUTH INDIAN') || combined.includes('SIB')) return 'South Indian Bank';
  if (combined.includes('DBS') || combined.includes('DIGIBANK')) return 'DBS Bank';
  if (combined.includes('AMEX') || combined.includes('AMERICAN EXPRESS')) return 'American Express';
  if (combined.includes('ONECARD')) return 'OneCard';
  if (combined.includes('SLICE')) return 'Slice';
  if (combined.includes('JUPITER')) return 'Jupiter';
  if (combined.includes('PHONEPE') || combined.includes('PHONPE')) return 'PhonePe';
  if (combined.includes('GPAY') || combined.includes('GOOGLE PAY') || combined.includes('TEZ')) return 'Google Pay';
  if (combined.includes('PAYTM')) return 'Paytm Bank';
  if (combined.includes('AMAZON PAY') || combined.includes('AMAZONPAY')) return 'Amazon Pay';

  return 'Bank';
}

/**
 * Inspects an SMS message with strict financial filtering and returns either
 * a valid ParsedTransaction or a structured IGNORED/FAILED reason (never storing raw SMS).
 */
export function inspectBankSms(
  body: string,
  sender: string = '',
  fallbackTimestamp?: string | Date
): SmsInspectionResult {
  if (!body || typeof body !== 'string' || !body.trim()) {
    return { parsed: null, status: 'IGNORED', reason: 'Empty SMS message' };
  }

  const text = body.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();

  // 1. Strictly ignore OTP / verification codes
  if (
    /\b(otp|one[\s-]?time[\s-]?password|verification code|secret code|login pin|mpin|tpin|passcode|security code|2fa|auth code)\b/i.test(
      text
    ) ||
    /\bis your\s+\d{4,8}\b/i.test(text)
  ) {
    return { parsed: null, status: 'IGNORED', reason: 'OTP or verification code filtered out' };
  }

  // 2. Strictly ignore Promotional / Marketing / Pre-approved offers / Job CTC ("LPA")
  if (
    /\b(pre-?approved|apply now|congratulations|congrats|eligible for|up\s*to\s*(?:rs\.?|inr|₹)|upto\s*(?:rs\.?|inr|₹)|click here|limited period offer|discount coupon|avail loan|get loan|loan offer|loan approved|instant loan|zero processing|credit limit increase|(?:credit|card|spend|spending|transaction|txn|daily|monthly|withdrawal)?\s*limit.*?(?:increased|enhanced|revised|upgraded|raised)|(?:increased|enhanced|revised|upgraded|raised).*?\blimit|exciting offers|exclusive offer|credit card offer|shop now|win up to|flat \d+% off|refer & earn|claim now|cashback offer|subscribe now|unsubscribe|salary package|ctc|\d+\s*lpa|sum assured|insurance cover|policy cover|maturity value|guaranteed return|bit\.ly|tinyurl|wa\.me)\b/i.test(
      text
    )
  ) {
    return { parsed: null, status: 'IGNORED', reason: 'Promotional or marketing message ignored' };
  }

  // 3. Strictly ignore Login / Security alerts
  if (
    /\b(logged in|login alert|successful login|new device login|session started|password changed|mpin changed|pin changed|pin reset|pin generated|biometric enabled)\b/i.test(
      text
    )
  ) {
    return { parsed: null, status: 'IGNORED', reason: 'Login or security alert ignored' };
  }

  // 4. Strictly ignore Failed / Declined / Unsuccessful transactions
  if (
    /\b(transaction failed|txn failed|payment failed|has failed|could not be processed|was declined|card declined|declined due to|unsuccessful|failed transaction|insufficient balance|insufficient funds|timed out|exceeded limit|invalid pin)\b/i.test(
      text
    )
  ) {
    return { parsed: null, status: 'FAILED', reason: 'Failed or declined transaction ignored' };
  }

  // 5. Strictly ignore General Bank Notices (KYC, statement ready, cheque, mandate setup/approval/max limit, EMI reminders without debit)
  if (
    /\b(update your kyc|re-?kyc|kyc pending|kyc expired|statement is ready|e-?statement|monthly statement|cheque book|cheque issued|cheque bounced|mandate created|mandate approved|mandate modified|mandate paused|mandate revoked|mandate cancelled|mandate.*(?:max|up\s*to)|autopay.*(?:registered|approved|created|modified|cancelled|limit|max)|e-?mandate.*(?:registered|approved|modified|cancelled)|emi reminder|payment reminder|bill is due|due date|minimum amount due|total amount due|will be debited|to be debited|scheduled to be debited|upcoming emi|credit score|cibil|dormant)\b/i.test(
      text
    )
  ) {
    return { parsed: null, status: 'IGNORED', reason: 'General bank notice or reminder ignored' };
  }

  // 6. Identify Credit/Debit Action (must be a real financial movement)
  const isRefundKeyword = /\b(refund|refunded|reversal|reversed back|money back|cashback)\b/i.test(text);
  const isDebit = /\b(debited|spent|paid|withdrawn|sent|deducted|purchase|transfer to|trf to|done on|payment of|txn of|transaction of|charged|auto-?debited)\b/i.test(
    text
  );
  const isCredit =
    /\b(credited|received|deposited|refunded|added to|refund of|credit of|money received|reversed to|credited back)\b/i.test(
      text
    ) ||
    (isRefundKeyword && /\b(to your|a\/c|account|card|wallet)\b/i.test(text) && !isDebit);

  if (!isDebit && !isCredit) {
    if (/\b(avl bal|avail bal|available balance|updated balance|account balance|clear balance|closing balance)\b/i.test(text)) {
      return {
        parsed: null,
        status: 'IGNORED',
        reason: 'Balance-only notification without debit or credit action',
      };
    }
    return {
      parsed: null,
      status: 'IGNORED',
      reason: 'No valid CREDIT or DEBIT transaction action detected',
    };
  }

  const explicitSelfCredit =
    /\b(credited\s+(?:to|in|into)\s+(?:your|ur|a\/c|acct|account|wallet|card)|credited\s+(?:with|by)|salary\s+credited|money\s+received|added\s+to\s+(?:your|ur|a\/c|account|wallet)|credited\s+back|reversed\s+to\s+(?:your|ur|a\/c|acct|account|card)|credit\s+of|deposited)\b/i.test(
      text
    );
  const hasStrongDebitPhrase =
    isDebit && /\b(debited|withdrawn|spent|purchase|auto-?debited)\b/i.test(text);
  const hasOwnAccountCredit =
    /\b(?:credited|reversed)\s+(?:to|in|into)\s+(?:your|ur|a\/c|acct|account|card)\b/i.test(
      text
    );

  let direction: 'CREDIT' | 'DEBIT' = 'CREDIT';
  if (isCredit && !isDebit) {
    direction = 'CREDIT';
  } else if (isDebit && !isCredit) {
    direction = 'DEBIT';
  } else if (isRefundKeyword) {
    direction = 'CREDIT';
  } else if (explicitSelfCredit) {
    direction = hasStrongDebitPhrase && !hasOwnAccountCredit ? 'DEBIT' : 'CREDIT';
  } else if (isDebit) {
    direction = 'DEBIT';
  }

  // 7. Context-Aware Amount Extraction: strip balance/limit/due/ref/account clauses first
  //    so "Avl Bal Rs. 2,50,000" or "Avl Lmt Rs. 4,50,000" or Ref numbers NEVER overwrite transaction amount!
  const strippedForAmount = text
    .replace(
      /(?:(?:avl|avail(?:able)?|clear|closing|current|ledger|net|min(?:imum)?|total|credit|card|max(?:imum)?|mandate|daily|per\s*day|spending)\s+(?:bal(?:ance)?|lmt|limit|due|amt|amount|cap)|bal(?:ance)?|lmt|limit)\s*(?:is|:|=|of)?\s*(?:rs\.?|inr|₹)?\s*[\d,]+(?:\.\d{1,2})?/gi,
      ' '
    )
    .replace(
      /(?:a\/c|acct|account|ac|card|ref(?:erence)?|utr|rrn|txn\s*id|order\s*id|crn|cust(?:omer)?\s*id)\s*(?:no\.?|ending|xx|x{2,4}|\*{2,4})?\s*[:#]?\s*[a-zA-Z0-9*xX\-]{4,24}/gi,
      ' '
    );

  let amount: number | null = null;
  const isPlausibleAmount = (val: number, rawToken: string, hasCurrencyOrDecimal: boolean): boolean => {
    if (!Number.isFinite(val) || val <= 0 || val > 50_000_000) return false;
    // Reject bare 8+ digit integer tokens (e.g. unlabelled ref/account numbers) without decimal or comma
    const digitsOnly = rawToken.replace(/[^0-9]/g, '');
    if (!hasCurrencyOrDecimal && !rawToken.includes(',') && !rawToken.includes('.') && digitsOnly.length >= 6) {
      return false;
    }
    return true;
  };

  // Tier 1: Action-verb preceded amount ("debited for Rs 500", "Txn of 1,200", "payment of 450.00")
  const verbBoundRegex =
    /(?:debited(?:\s+(?:by|with|for|of))?|credited(?:\s+(?:by|with|for|of))?|spent(?:\s+(?:of|with|for))?|paid(?:\s+(?:of|for))?|withdrawn(?:\s+(?:of|for))?|deducted(?:\s+(?:by|of|for))?|refund(?:\s+of)?|reversal\s+of|txn\s+of|transaction\s+of|purchase\s+of|payment\s+of|transfer\s+of|credit\s+of|debit\s+of|amt\s*(?:of|is|:)?|amount\s*(?:of|is|:)?)\s*(?:is|:)?\s*(rs\.?|inr|₹)?\s*([\d,]+(?:\.\d{1,2})?)/i;
  const t1 = strippedForAmount.match(verbBoundRegex);
  if (t1) {
    const val = parseFloat(t1[2].replace(/,/g, ''));
    if (isPlausibleAmount(val, t1[2], Boolean(t1[1]) || t1[2].includes('.'))) {
      amount = val;
    }
  }

  // Tier 2: Currency-prefixed amount in balance/limit-stripped text
  if (amount === null) {
    const t2 = strippedForAmount.match(/(?:rs\.?|inr|₹)\s*([\d,]+(?:\.\d{1,2})?)/i);
    if (t2) {
      const val = parseFloat(t2[1].replace(/,/g, ''));
      if (isPlausibleAmount(val, t2[1], true)) {
        amount = val;
      }
    }
  }

  // Tier 3: Amount immediately preceding action verb ("500.00 debited", "500 paid")
  if (amount === null) {
    const t3 = strippedForAmount.match(
      /(?<![-\d])([\d,]+(?:\.\d{1,2})?)\s*(?:has\s+been\s+|is\s+|was\s+)?(?:debited|credited|spent|paid|withdrawn|deducted)/i
    );
    if (t3) {
      const val = parseFloat(t3[1].replace(/,/g, ''));
      if (isPlausibleAmount(val, t3[1], t3[1].includes('.') || t3[1].includes(','))) {
        amount = val;
      }
    }
  }

  if (amount === null) {
    return { parsed: null, status: 'IGNORED', reason: 'No valid monetary amount found in SMS' };
  }

  // 8. Extract Account / Card Mask
  let accountMask = 'XX0000';
  const accPatterns = [
    /(?:a\/c|acct|account|ac)\s*(?:no\.?)?\s*(?:ending\s*(?:with\s*)?)?[xX*]*([0-9]{3,6})/i,
    /(?:card)\s+(?:ending\s*(?:with\s*)?)?[xX*]*([0-9]{4})/i,
    /(?:xxxx|XX|\*{2,4})([0-9]{4})/i,
  ];
  for (const p of accPatterns) {
    const m = text.match(p);
    if (m) {
      accountMask = `XX${m[1]}`;
      break;
    }
  }

  // 9. Available Balance / Available Credit Limit
  let parsedBalance: number | undefined;
  let parsedCreditLimit: number | undefined;
  const balMatch = text.match(
    /(?:avl\s*bal(?:ance)?|avail\s*bal(?:ance)?|available\s*balance|avl\.?\s*bal|clear\s*bal|bal(?:ance)?|avl\s*lmt|avail(?:able)?\s*(?:credit\s*)?limit|avail\s*limit)\s*(?:is|:)?\s*(?:rs\.?|inr|₹)?\s*([\d,]+(?:\.\d{1,2})?)/i
  );
  if (balMatch) {
    const v = parseFloat(balMatch[1].replace(/,/g, ''));
    if (!isNaN(v)) parsedBalance = v;
  }

  const limitMatch = text.match(
    /(?:total\s*credit\s*limit|credit\s*limit(?:\s*of)?|card\s*limit)\s*(?:is|:)?\s*(?:rs\.?|inr|₹)?\s*([\d,]+(?:\.\d{1,2})?)/i
  );
  if (limitMatch && !/avail(?:able)?\s*(?:credit\s*)?limit/i.test(limitMatch[0])) {
    const lv = parseFloat(limitMatch[1].replace(/,/g, ''));
    if (!isNaN(lv) && lv > 0) parsedCreditLimit = lv;
  }

  // 10. Reference ID
  let referenceId: string | undefined;
  const refMatch = text.match(
    /(?:upi\s*ref(?:\s*no\.?)?|ref(?:\s*no\.?)?|utr(?:\s*no\.?)?|rrn|reference(?:\s*no\.?)?)\s*:?\s*([a-zA-Z0-9]{6,24})/i
  );
  if (refMatch) referenceId = refMatch[1];

  // 11. Payment Mode
  let paymentMode = 'OTHER';
  if (/\bupi\b/i.test(text)) paymentMode = 'UPI';
  else if (/\b(atm|wdl|cash withdrawal)\b/i.test(text)) paymentMode = 'ATM';
  else if (/\b(card|pos|debit card|credit card)\b/i.test(text)) paymentMode = 'CARD';
  else if (/\bneft\b/i.test(text)) paymentMode = 'NEFT';
  else if (/\bimps\b/i.test(text)) paymentMode = 'IMPS';
  else if (/\brtgs\b/i.test(text)) paymentMode = 'RTGS';
  else if (/\bnetbanking\b/i.test(text)) paymentMode = 'NETBANKING';

  // 12. Merchant Extraction
  let merchant: string | undefined;
  const toAtMatch = text.match(
    /\b(?:to|at|towards|from)\s+(?!VPA\b|A\/c\b|Account\b|your\b)([A-Za-z0-9][A-Za-z0-9\s._\-&]{2,34}?)(?=\s+(?:on|ref|avl|bal|via|using|dated|from|a\/c|utr|upi|info|for|has|was|is)\b|[.,;]|$)/i
  );
  if (toAtMatch) merchant = toAtMatch[1].trim();

  if (!merchant) {
    const vpaMatch = text.match(/\bVPA\s+([A-Za-z0-9._\-]+@[A-Za-z0-9.\-]+)/i);
    if (vpaMatch) {
      merchant = vpaMatch[1].split('@')[0].replace(/[._\-]/g, ' ').trim();
    }
  }

  if (!merchant) {
    const infoMatch = text.match(
      /\b(?:info:|trf to|info\s*-)\s*([A-Za-z0-9][A-Za-z0-9\s._\-&]{2,34}?)(?=\s+(?:ref|utr|on|avl|bal)\b|[.,;]|$)/i
    );
    if (infoMatch) merchant = infoMatch[1].trim();
  }

  if (!merchant) {
    const broadMatch = text.match(
      /(?:to|at|info|towards)\s+([A-Za-z0-9\s._@\-]{3,35}?)(?:\s+(?:on|ref|avl|bal|via|using|dated|\.))/i
    );
    if (broadMatch) merchant = broadMatch[1].trim();
  }

  if (merchant) {
    merchant = merchant
      .replace(/^vpa\s+/i, '')
      .replace(/^upi[-\s]/i, '')
      .replace(/^(the\s+)/i, '')
      .trim();
    if (merchant.length > 40) merchant = merchant.slice(0, 40).trim();
  }

  // 13. Bank Identification
  const bankName = identifyIndianBank(text, sender);

  // 14. Extract True Transaction Date from SMS Body
  const transactionDate = extractTransactionDate(text, fallbackTimestamp);

  // 15. Special transaction flags & unified audit classification
  const isSelfTransfer =
    /\b(own account|self transfer|internal transfer|same bank transfer|between your accounts|transfer to your own|linked account transfer|trf to self|to own a\/c)\b/i.test(
      text
    );
  const isCashback =
    direction === 'CREDIT' &&
    /\b(cashback|reward credited|cashback received|reward points credited)\b/i.test(text);
  const isReversalKeyword = /\b(reversal|reversed back|auto-?reversed|txn reversed|transaction reversed)\b/i.test(text);
  const isRefund = direction === 'CREDIT' && (isRefundKeyword || isReversalKeyword) && !isCashback;
  const isCcPayment =
    /\b(credit card bill|credit card payment|card payment|cc payment|cc bill|paid towards.*card|payment towards.*credit card|cred\.club|cred pay|card ending.*\b(?:credited|payment received))\b/i.test(
      text
    );

  // Extract explicit target credit card mask on bill payment SMS (e.g. "Credit Card XX9012" or "card ending 4321")
  let targetCardMask: string | undefined;
  if (isCcPayment) {
    const targetMaskMatch = text.match(
      /(?:credit\s*card|card\s*(?:no\.?|ending|xx|x{2,4})|towards\s+card)\s*(?:no\.?|ending\s*(?:with|in)?|xx|\*+)?\s*([0-9]{4})/i
    );
    if (targetMaskMatch) {
      targetCardMask = `XX${targetMaskMatch[1]}`;
    } else if (/credit\s*card/i.test(text) && direction === 'CREDIT' && accountMask !== 'XX0000') {
      targetCardMask = accountMask;
    }
  }

  const isCardTransaction =
    !isCcPayment &&
    /\b(credit card|cc txn|spent on.*card|card ending|on your card)\b/i.test(text) &&
    !/\b(a\/c|acct|account)\b/i.test(text.split(/card/i)[0] || '');

  const isLoanDisbursal =
    direction === 'CREDIT' &&
    !isRefund &&
    !isCashback &&
    /\b(loan disbursed|loan amount.*credited|loan credited|personal loan|home loan|auto loan|gold loan|mudra loan|credit line.*disbursed|bajaj finserv.*disbursed)\b/i.test(
      text
    );

  const isLoanRepayment =
    direction === 'DEBIT' &&
    !isCcPayment &&
    /\b(emi\b|loan emi|loan repayment|loan installment|home loan|personal loan|car loan|auto loan|bajaj finance)\b/i.test(
      text
    );

  const isInvestment =
    direction === 'DEBIT' &&
    !isCcPayment &&
    /\b(zerodha|groww|upstox|angel one|angel broking|kuvera|coin by zerodha|sip|mutual fund|amc|cams|kfintech|nse|bse|ppf|nps|sovereign gold|fd booked|fixed deposit|smallcase|icicidirect|hdfc securities|kotak securities)\b/i.test(
      text
    );

  const isInterest =
    direction === 'CREDIT' &&
    !isRefund &&
    !isCashback &&
    /\b(interest credited|int\.?\s*pd|savings interest|quarterly interest|fd interest)\b/i.test(text);

  const isBankCharges =
    direction === 'DEBIT' &&
    !isCcPayment &&
    /\b(annual fee|sms charge|maintenance charge|cheque bounce charge|service charge|gst charge|late fee|minimum balance charge|markup fee|convenience fee)\b/i.test(
      text
    );

  const isAtmWithdrawal =
    direction === 'DEBIT' &&
    !isCardTransaction &&
    /\b(atm\b|cash withdrawal|atm wdl|nfs.*wdl)\b/i.test(text);

  const isCashDeposit =
    direction === 'CREDIT' &&
    /\b(cash deposit|cdm deposit|cash deposited)\b/i.test(text);

  // 16. Financial Classification (Unified across Web, Android, and Supabase)
  let transactionType: ParsedTransaction['transaction_type'] = 'UNCLASSIFIED';
  if (isCcPayment) {
    transactionType = 'CC_BILL_PAYMENT';
  } else if (isSelfTransfer) {
    transactionType = 'TRANSFER';
  } else if (isCashback) {
    transactionType = 'CASHBACK';
  } else if (isReversalKeyword && direction === 'CREDIT') {
    transactionType = 'REVERSAL';
  } else if (isRefund) {
    transactionType = 'REFUND';
  } else if (isLoanDisbursal) {
    transactionType = 'LOAN_DISBURSAL';
  } else if (isLoanRepayment) {
    transactionType = 'LOAN_REPAYMENT';
  } else if (isInvestment) {
    transactionType = 'INVESTMENT';
  } else if (isInterest) {
    transactionType = 'INTEREST';
  } else if (isCashDeposit) {
    transactionType = 'CASH_DEPOSIT';
  } else if (isAtmWithdrawal) {
    transactionType = 'ATM_WITHDRAWAL';
  } else if (isBankCharges) {
    transactionType = 'BANK_CHARGES';
  } else if (isCardTransaction && direction === 'DEBIT') {
    transactionType = 'CC_PURCHASE';
  } else if (direction === 'CREDIT') {
    transactionType = 'INCOME';
  } else {
    transactionType = 'EXPENSE';
  }

  let category = classifyMerchant(merchant || '', text);
  if (transactionType === 'CC_BILL_PAYMENT') category = 'Bills & Utilities';
  else if (transactionType === 'CASHBACK') category = 'Cashback';
  else if (transactionType === 'LOAN_DISBURSAL') category = 'Loan Disbursement';
  else if (transactionType === 'LOAN_REPAYMENT') category = 'Loans & EMI';
  else if (transactionType === 'INVESTMENT') category = 'Investments';
  else if (transactionType === 'TRANSFER') category = 'Transfer';
  else if (transactionType === 'ATM_WITHDRAWAL' || transactionType === 'CASH_DEPOSIT') category = 'Cash';

  return {
    status: 'VALID',
    parsed: {
      amount,
      direction,
      bank_name: bankName,
      account_mask: accountMask,
      merchant,
      reference_id: referenceId,
      payment_mode: paymentMode,
      parsed_available_balance: parsedBalance,
      parsed_credit_limit: parsedCreditLimit,
      target_card_mask: targetCardMask,
      transaction_date: transactionDate,
      transaction_type: transactionType,
      transaction_category: category,
      is_failed: false,
      is_self_transfer: isSelfTransfer,
      is_cashback: isCashback,
      is_refund: isRefund,
      is_card_transaction: isCardTransaction,
      is_investment: isInvestment,
      is_loan: isLoanDisbursal || isLoanRepayment,
    },
  };
}

export function parseBankSms(
  body: string,
  sender: string = '',
  fallbackTimestamp?: string | Date
): ParsedTransaction | null {
  return inspectBankSms(body, sender, fallbackTimestamp).parsed;
}
