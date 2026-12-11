// ============================================================
//  RAFFLE CONFIGURATION — edit this file for your event
// ============================================================
//
//  quantity : how many of this prize exist in the draw pool.
//             The chance of drawing a prize = its remaining quantity
//             divided by all remaining prizes (like real tickets in a box).
//  tier     : label shown above the prize name.
//  color    : accent color for the tier label.
//  emoji    : icon printed on the ticket.
//
//  The live stock is kept in Supabase (table raffle_prizes), not here.
//  After changing this list, load it from the tablet:
//  staff menu (hold the RHIC logo for 7 seconds) → Prizes → Reset raffle.
//  Reset puts every prize back to full stock and clears the winners list.

export const EVENT = {
  title: 'Grand Raffle Draw',
  subtitle: '✦ Welcome to the ✦',
  collectNote: 'Show this ticket at the prize counter',
};

export const PRIZES = [
  { name: 'Smartphone',        emoji: '📱', quantity: 1,  tier: 'Grand Prize',  color: '#c8961e' },
  { name: 'Smart Watch',       emoji: '⌚', quantity: 2,  tier: 'Major Prize',  color: '#8d3fd6' },
  { name: 'Wireless Earbuds',  emoji: '🎧', quantity: 3,  tier: 'Major Prize',  color: '#8d3fd6' },
  { name: '$50 Gift Voucher',  emoji: '🎁', quantity: 10, tier: 'Special Prize', color: '#d6336c' },
  { name: 'Coffee Mug',        emoji: '☕', quantity: 25, tier: 'Lucky Prize',  color: '#1c8f7a' },
  { name: 'Tote Bag',          emoji: '👜', quantity: 25, tier: 'Lucky Prize',  color: '#1c8f7a' },
  { name: 'Chocolate Box',     emoji: '🍫', quantity: 30, tier: 'Lucky Prize',  color: '#1c8f7a' },
  { name: 'Keychain',          emoji: '🔑', quantity: 50, tier: 'Lucky Prize',  color: '#1c8f7a' },
];
