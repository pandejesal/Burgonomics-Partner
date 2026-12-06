/**
 * Porter 3PL Delivery Client Service — live OTP handover and manual in-store
 * dispatch only. Fare quotes are server-authoritative
 * (partnerFunctionsApi.dispatchQuote); the old client-side rate card was
 * removed as fabricated.
 */
import { partnerFunctionsApi } from './partnerFunctionsApi';

export interface PorterDispatchResult {
  porterOrderId: string;
  riderName: string;
  riderPhone: string;
  riderVehicleNumber: string;
  trackingUrl: string;
  estimatedDeliveryMinutes: number;
}

/**
 * Verifies Customer 4-digit Delivery OTP on handover from the Partner POS.
 */
export async function verifyDeliveryOtp(params: {
  orderId: string;
  otp: string;
  staffName?: string;
}): Promise<{ success: boolean; orderId: string; deliveredAt: string }> {
  const { orderId, otp, staffName } = params;
  if (!orderId || !otp) {
    throw new Error("Order ID and 4-digit OTP are required");
  }

  return await partnerFunctionsApi.verifyDeliveryOtp({ orderId, otp, staffName });
}

/**
 * Fallback Manual Dispatch from Branch POS Terminal device when Porter riders are unavailable.
 */
export async function manualBranchDispatch(params: {
  orderId: string;
  riderName: string;
  riderPhone: string;
  staffName?: string;
  notes?: string;
}): Promise<{ success: boolean; orderId: string; riderName: string; riderPhone: string }> {
  const { orderId, riderName, riderPhone, staffName, notes } = params;
  if (!orderId || !riderName || !riderPhone) {
    throw new Error("Order ID, rider name, and rider phone are required for manual dispatch");
  }

  return await partnerFunctionsApi.manualBranchDispatch({
    orderId,
    riderName,
    riderPhone,
    staffName,
    notes,
  });
}
