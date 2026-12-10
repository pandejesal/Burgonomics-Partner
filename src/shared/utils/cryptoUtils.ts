/**
 * Cryptographically secure utilities.
 * Completely replaces insecure Math.random() usage for unique identifiers and tokens.
 */

/**
 * Generates a cryptographically secure random alphanumeric string of the specified length.
 */
export function generateSecureId(length = 12): string {
  const charset =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const cryptoObj =
    typeof globalThis !== "undefined" && globalThis.crypto
      ? globalThis.crypto
      : undefined;

  if (cryptoObj && typeof cryptoObj.getRandomValues === "function") {
    const randomArray = new Uint32Array(length);
    cryptoObj.getRandomValues(randomArray);
    let result = "";
    for (let i = 0; i < length; i++) {
      result += charset[randomArray[i] % charset.length];
    }
    return result;
  }

  // No secure source: a predictable id is worse than no id. Fail loudly.
  throw new Error(
    "Secure randomness is unavailable — refusing to generate a guessable id.",
  );
}
