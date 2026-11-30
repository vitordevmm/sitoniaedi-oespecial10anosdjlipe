export const INFLUENCER_COMMISSION_PER_TICKET = 2;

export function calculateInfluencerCommission(approvedTickets: number): number {
  return Math.max(0, approvedTickets) * INFLUENCER_COMMISSION_PER_TICKET;
}
