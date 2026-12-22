/**
 * Construit un numéro international (E.164) à partir du numéro saisi et du pays.
 * Accepte "07 00 00 00 00", "0700000000" ou "+225 07 00 00 00 00" ; pour un pays à préfixe
 * national (France, 9 chiffres) : "06 12 34 56 78", "612345678" ou "+33 6 12 34 56 78".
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
  // Préfixe national « 0 » des numéros à longueur impaire (France : « 06 12 34 56 78 » ou
  // « +33 06… » → 9 chiffres utiles). Même règle que la saisie de l'app ; un numéro ivoirien
  // (10 chiffres, le 0 en fait partie) n'est jamais raccourci.
  if (
    country.phoneLength % 2 === 1 &&
    digits.length === country.phoneLength + 1 &&
    digits.startsWith('0')
  ) {
    digits = digits.slice(1);
  }
  if (digits.length !== country.phoneLength) return null;
  return `+${codeDigits}${digits}`;
}
