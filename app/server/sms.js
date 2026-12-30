/** Sends sign-in codes. Only the test sender exists today: it hands the code back so the page can show it.
 *  A real provider needs the same sendOtp(phone, code) and must return {} so the code never reaches the browser. */
export function makeSms(config) {
  if (!config.testMode) throw new Error('No SMS provider is connected.');
  return { sendOtp: async (_phone, code) => ({ testCode: code }) };
}
