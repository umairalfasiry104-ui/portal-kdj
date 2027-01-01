import assert from 'node:assert/strict';
import {
  calculateDepartureNetAmount,
  calculateReferralDepartureDiscount
} from '../lib/h2-package-pricing.mjs';

const fixedAll = calculateReferralDepartureDiscount({
  baseAmount: 42000000, targetScope: 'DEPARTURE_ONLY',
  discountType: 'FIXED', discountValue: 2000000, appliesTo: 'ALL'
});
assert.equal(fixedAll, 2000000);

const percentAll = calculateReferralDepartureDiscount({
  baseAmount: 42000000, targetScope: 'BOTH',
  discountType: 'PERCENT', discountValue: 10.5, appliesTo: 'ALL'
});
assert.equal(percentAll, 4410000);

const platinumOnlyOnRegular = calculateReferralDepartureDiscount({
  baseAmount: 42000000, packageIsPlatinum: false,
  targetScope: 'DEPARTURE_ONLY', discountType: 'FIXED',
  discountValue: 2000000, appliesTo: 'PLATINUM_ONLY'
});
assert.equal(platinumOnlyOnRegular, 0);

const platinumOnlyOnPlatinum = calculateReferralDepartureDiscount({
  baseAmount: 42000000, packageIsPlatinum: true,
  targetScope: 'DEPARTURE_ONLY', discountType: 'FIXED',
  discountValue: 2000000, appliesTo: 'PLATINUM_ONLY'
});
assert.equal(platinumOnlyOnPlatinum, 2000000);

const registrationOnly = calculateReferralDepartureDiscount({
  baseAmount: 42000000, targetScope: 'REGISTRATION_ONLY',
  discountType: 'FIXED', discountValue: 2000000, appliesTo: 'ALL'
});
assert.equal(registrationOnly, 0);

const percent100 = calculateReferralDepartureDiscount({
  baseAmount: 10000000, targetScope: 'BOTH',
  discountType: 'PERCENT', discountValue: 100, appliesTo: 'ALL'
});
assert.equal(percent100, 9999999);
assert.equal(calculateDepartureNetAmount(10000000, 9999999), 1);
assert.equal(calculateDepartureNetAmount(10000000, 10000000), null);
assert.equal(calculateReferralDepartureDiscount({
  baseAmount: 0, targetScope: 'BOTH', discountType: 'FIXED',
  discountValue: 1000, appliesTo: 'ALL'
}), 0);
assert.equal(calculateReferralDepartureDiscount({
  baseAmount: 10000000, targetScope: 'BOTH', discountType: 'PERCENT',
  discountValue: 101, appliesTo: 'ALL'
}), 0);

console.log('[PASS] H2 departure referral fixed/percent/scope/Platinum and positive-net unit cases.');
