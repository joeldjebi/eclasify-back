/** Opérations de stockage communes aux modes local et S3. */
export interface StorageDriver {
  /** Envoie un fichier local vers le stockage, sous la clé donnée. */
  put(key: string, filePath: string, contentType: string): Promise<void>;
  /** Récupère un fichier du stockage vers un chemin local. */
  download(key: string, destPath: string): Promise<void>;
  /** Lien de lecture temporaire. */
  signedUrl(key: string, ttlSeconds: number): Promise<string>;
  delete(key: string): Promise<void>;
}
