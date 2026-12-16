/** Opérations de stockage communes aux modes local et S3. */
export interface StorageDriver {
  /** Envoie un fichier local vers le stockage, sous la clé donnée. */
  put(
    key: string,
    filePath: string,
    contentType: string,
    cacheControl?: string,
  ): Promise<void>;
  /** Récupère un fichier du stockage vers un chemin local. */
  download(key: string, destPath: string): Promise<void>;
  /** Contenu texte d'un petit fichier (playlist HLS). */
  readText(key: string): Promise<string>;
  /**
   * Lien de lecture temporaire. Avec `stableWindowSeconds`, le lien est identique pour toutes les
   * demandes d'une même fenêtre (ex. l'heure) et expire à début de fenêtre + ttlSeconds : le cache
   * des lecteurs et du navigateur peut alors resservir les mêmes URL.
   */
  signedUrl(
    key: string,
    ttlSeconds: number,
    stableWindowSeconds?: number,
  ): Promise<string>;
  delete(key: string): Promise<void>;
  /** Supprime tous les fichiers dont la clé commence par ce dossier (ex. « …/hls/ »). */
  deletePrefix(prefix: string): Promise<void>;
}
