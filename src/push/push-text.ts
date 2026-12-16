/** Lien d'ouverture interne : eclesify://app/<chemin> (voir docs/push-notifications.md). */
export const PUSH_ROUTE_PATTERN =
  /^eclesify:\/\/app(\/[A-Za-z0-9._~-]+)*(\?[A-Za-z0-9=&._~%-]*)?$/;

/** Image : https obligatoire (iOS refuse le http en clair). */
export const PUSH_IMAGE_PATTERN = /^https:\/\/[^\s]+$/i;

/**
 * Remplace {prenom} et {nom} par les valeurs du fidèle. Sans valeur, le mot disparaît
 * proprement : « Bonjour {prenom}, » → « Bonjour, ».
 */
export function personalize(
  text: string,
  person: { firstName?: string | null; lastName?: string | null },
): string {
  return text
    .replace(/\{prenom\}/gi, person.firstName?.trim() ?? '')
    .replace(/\{nom\}/gi, person.lastName?.trim() ?? '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ +([,.])/g, '$1')
    .trim();
}

/** Données envoyées à l'app avec la notification (FCM n'accepte que du texte) ; type : campaign | teaching | live. */
export function pushData(
  campaignId: string | null,
  route: string | null | undefined,
  type = 'campaign',
): Record<string, string> {
  return {
    type,
    ...(route ? { route } : {}),
    ...(campaignId ? { campaignId } : {}),
  };
}
