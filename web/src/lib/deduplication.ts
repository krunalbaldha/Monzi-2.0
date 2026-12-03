import crypto from 'crypto';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function toIstDateTimeSeconds(dateObj: Date): string {
  return new Date(dateObj.getTime() + IST_OFFSET_MS).toISOString().slice(0, 19); // YYYY-MM-DDTHH:mm:ss IST
}

/**
 * Computes a deterministic SHA-256 fingerprint for bank SMS transactions
 * to prevent duplicates during historical scans, delayed SMS, and live stream ingestion.
 *
 * Strategy:
 * - With reference_id (>= 6 chars): reference_id + bank_name + amount + direction + YYYY-MM-DD (IST)
 *   (day granularity ensures delayed or re-sent SMS with the same reference ID dedupe cleanly).
 * - Without reference_id: exact timestamp to the second in IST + amount + direction + bank_name + account_mask + merchant + optional occurrence_index
 *   so two legitimate rapid transactions without reference IDs in the same hour do NOT silently collide,
 *   while re-scanning the identical SMS (same SMS received second) still deduplicates deterministically.
 */
export function generateSmsFingerprint(params: {
  transaction_date: string;
  amount: number;
  direction: string;
  bank_name?: string;
  account_mask: string;
  reference_id?: string;
  merchant?: string;
  occurrence_index?: number;
}): string {
  const normAmount = Number(params.amount).toFixed(2);
  const normDir = params.direction.trim().toUpperCase();
  const normBank = (params.bank_name || 'bank').trim().toLowerCase().replace(/\s+/g, '');
  const normMask = (params.account_mask || 'xx0000').trim().toLowerCase();

  const parsedDate = new Date(params.transaction_date);
  const dateObj = isNaN(parsedDate.getTime()) ? new Date() : parsedDate;
  const istSeconds = toIstDateTimeSeconds(dateObj);

  const normRef = (params.reference_id || '').trim().toLowerCase();

  let payload: string;

  if (normRef.length >= 6) {
    const dateDay = dateObj.toISOString().slice(0, 10); // YYYY-MM-DD (day granularity for UTR/ref dedup)
    payload = `${normRef}|${normBank}|${normAmount}|${normDir}|${dateDay}`;
  } else {
    const normMerchant = (params.merchant || '').trim().toLowerCase().replace(/\s+/g, '').slice(0, 16);
    const seq = params.occurrence_index !== undefined ? `|seq=${params.occurrence_index}` : '';
    payload = `${istSeconds}|${normBank}|${normAmount}|${normDir}|${normMask}|${normMerchant}${seq}`;
  }

  return crypto.createHash('sha256').update(payload).digest('hex');
}

/**
 * Legacy hour-bucket SHA-256 fingerprint (used prior to Audit 007).
 * Allows duplicate checks to match existing historical DB rows during re-scans without blocking rapid new purchases.
 */
export function generateLegacyHourFingerprint(params: {
  transaction_date: string;
  amount: number;
  direction: string;
  account_mask: string;
  merchant?: string;
}): string {
  const parsedDate = new Date(params.transaction_date);
  const dateObj = isNaN(parsedDate.getTime()) ? new Date() : parsedDate;
  const dateHour = dateObj.toISOString().slice(0, 13);
  const normAmount = Number(params.amount).toFixed(2);
  const normDir = params.direction.trim().toUpperCase();
  const normMask = (params.account_mask || 'xx0000').trim().toLowerCase();
  const normMerchant = (params.merchant || '').trim().toLowerCase().replace(/\s+/g, '').slice(0, 12);
  return crypto
    .createHash('sha256')
    .update(`${dateHour}|${normAmount}|${normDir}|${normMask}|${normMerchant}`)
    .digest('hex');
}
