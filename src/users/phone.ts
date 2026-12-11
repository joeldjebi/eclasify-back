/**
 * Construit un numéro international (E.164) à partir du numéro saisi et du pays.
 * Accepte "07 00 00 00 00", "0700000000" ou "+225 07 00 00 00 00".
 * Retourne null si le numéro n'a pas la bonne longueur pour ce pays.
 */
export function toE164(
  input: string,
  country: { phoneCode: string; phoneLength: number },
): string | null {
  const codeDigits = country.phoneCode.replace(/\D/g, '');
  let digits = input.replace(/\D/g, '');
  if (
    input.trim().startsWith('+') ||
    digits.length === codeDigits.length + country.phoneLength
  ) {
    if (!digits.startsWith(codeDigits)) return null;
    digits = digits.slice(codeDigits.length);
  }
  if (digits.length !== country.phoneLength) return null;
  return `+${codeDigits}${digits}`;
}
