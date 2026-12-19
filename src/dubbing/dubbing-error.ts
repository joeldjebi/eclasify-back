/** Échec d'un traitement de doublage : `message` lisible par l'église, `retryable` = vaut la peine de réessayer. */
export class DubbingError extends Error {
  constructor(
    message: string,
    readonly retryable = true,
  ) {
    super(message);
    this.name = 'DubbingError';
  }
}
