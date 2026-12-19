/** Échec d'une tâche de sous-titres : `message` lisible par l'église, `retryable` = vaut la peine de réessayer. */
export class SubtitleError extends Error {
  constructor(
    message: string,
    readonly retryable = true,
  ) {
    super(message);
    this.name = 'SubtitleError';
  }
}
