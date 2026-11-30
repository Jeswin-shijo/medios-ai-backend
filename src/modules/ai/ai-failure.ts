/**
 * A plain reason for staff when the AI provider returned an error, from the provider's own
 * message. Only these fixed sentences reach the screen, never the provider's text.
 */
export function providerErrorReason(detail: string | undefined, fallback: string): string {
  const d = detail ?? '';
  if (/credit balance/i.test(d)) return 'The Anthropic account has no credit left. Add credits in the Anthropic Console (Plans & Billing), then try again.';
  if (/x-api-key|authentication|invalid.*key|401/i.test(d)) return 'The server\'s Anthropic API key was rejected. Check ANTHROPIC_API_KEY on the server.';
  if (/rate.?limit|429/i.test(d)) return 'Too many AI requests right now. Wait a minute and try again.';
  if (/overloaded|529|503/i.test(d)) return 'The AI service is busy. Try again in a moment.';
  return fallback;
}
