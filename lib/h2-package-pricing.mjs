export function calculateReferralDepartureDiscount({
  baseAmount,
  packageIsPlatinum = false,
  targetScope,
  discountType,
  discountValue,
  appliesTo
}) {
  if (!Number.isSafeInteger(baseAmount) || baseAmount <= 0) return 0;
  if (!['DEPARTURE_ONLY', 'BOTH'].includes(targetScope)) return 0;
  if (appliesTo === 'PLATINUM_ONLY' && packageIsPlatinum !== true) return 0;
  if (!['ALL', 'PLATINUM_ONLY'].includes(appliesTo)) return 0;

  const value = Number(discountValue);
  if (!Number.isFinite(value) || value < 0) return 0;
  if (discountType === 'PERCENT' && value > 100) return 0;
  if (discountType === 'FIXED' && !Number.isSafeInteger(value)) return 0;
  if (!['FIXED', 'PERCENT'].includes(discountType)) return 0;

  const rawDiscount = discountType === 'PERCENT'
    ? Math.round(baseAmount * value / 100)
    : value;
  return Math.min(Math.max(0, rawDiscount), baseAmount - 1);
}

export function calculateDepartureNetAmount(baseAmount, discountAmount) {
  if (!Number.isSafeInteger(baseAmount) || baseAmount <= 0) return null;
  if (!Number.isSafeInteger(discountAmount) || discountAmount < 0 || discountAmount >= baseAmount) return null;
  return baseAmount - discountAmount;
}
