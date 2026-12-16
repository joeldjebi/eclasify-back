import { withConversionLock } from './conversion-lock';

type Priority = 'high' | 'low';
interface Job {
  run: () => Promise<void>;
  done: () => void;
}

/**
 * File des conversions de la machine : une seule à la fois. Les traitements des envois
 * (priorité « high ») passent avant le rattrapage HLS des anciens messages (« low »).
 * Chaque conversion prend aussi le verrou de fichier, pour ne jamais tourner en même temps
 * qu'une conversion lancée par un autre processus (script de rattrapage).
 */
export class ConversionQueue {
  private readonly high: Job[] = [];
  private readonly low: Job[] = [];
  private running = false;
  private idle: (() => void)[] = [];

  constructor(private readonly lockPath?: string) {}

  /** Ajoute une conversion ; la promesse se résout à sa fin (les erreurs doivent être gérées par `run`). */
  add(run: () => Promise<void>, priority: Priority = 'high'): Promise<void> {
    return new Promise<void>((done) => {
      (priority === 'high' ? this.high : this.low).push({ run, done });
      void this.pump();
    });
  }

  /** Se résout quand plus rien n'est en cours ni en attente. */
  whenIdle(): Promise<void> {
    if (!this.running && this.high.length + this.low.length === 0) {
      return Promise.resolve();
    }
    return new Promise((resolve) => this.idle.push(resolve));
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    const job = this.high.shift() ?? this.low.shift();
    if (!job) {
      this.idle.splice(0).forEach((resolve) => resolve());
      return;
    }
    this.running = true;
    try {
      await withConversionLock(job.run, this.lockPath);
    } catch {
      // l'erreur est déjà traitée (et journalisée) par la conversion elle-même
    } finally {
      this.running = false;
      job.done();
      void this.pump();
    }
  }
}
