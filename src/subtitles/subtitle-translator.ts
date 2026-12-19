import Anthropic, {
  APIConnectionError,
  APIError,
  InternalServerError,
  RateLimitError,
} from '@anthropic-ai/sdk';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env } from '../config/env.validation';
import { SubtitleError } from './subtitle-error';
import {
  applyTranslation,
  checkTranslation,
  Cue,
  makeBatches,
  SubtitleLanguage,
  TranslationBatch,
} from './subtitle-rules';

/** Traduction fr ↔ en des sous-titres : l'API Claude en production, un faux traducteur dans les tests. */
export interface SubtitleTranslator {
  isAvailable(): boolean;
  /** Même nombre de sous-titres, mêmes temps ; seuls les textes changent. */
  translate(
    cues: Cue[],
    from: SubtitleLanguage,
    to: SubtitleLanguage,
  ): Promise<Cue[]>;
}

export const SUBTITLE_TRANSLATOR = Symbol('SUBTITLE_TRANSLATOR');

/** Prompt système fixe : mis en cache côté API (identique d'un lot à l'autre). */
export const TRANSLATION_SYSTEM_PROMPT = `Tu es traducteur de prédications chrétiennes (français ↔ anglais). Tu reçois des sous-titres numérotés d'un message prêché, avec quelques lignes de contexte avant et après (à ne PAS traduire), et tu renvoies leur traduction.

Règles :
- Traduis uniquement les lignes de "segments", une traduction par ligne, avec le même indice "i". Autant de lignes en sortie qu'en entrée, dans le même ordre.
- Garde le registre oral du prédicateur : phrases naturelles, tutoiement ou vouvoiement comme dans la source, exclamations et interpellations conservées. Pas de style écrit ou littéraire.
- Une phrase peut être coupée sur plusieurs lignes : garde les coupures aux mêmes endroits quand c'est possible, sans répéter ni déplacer d'idées d'une ligne à l'autre.
- Convertis les références bibliques et les noms des livres (Jean 3:16 ↔ John 3:16, 1 Corinthiens ↔ 1 Corinthians, Apocalypse ↔ Revelation, Psaumes ↔ Psalms…).
- Utilise les termes consacrés de la langue cible (Saint-Esprit ↔ Holy Spirit, Seigneur ↔ Lord, Évangile ↔ Gospel, repentance ↔ repentance, grâce ↔ grace…). Pour une citation biblique, préfère la formulation usuelle des Bibles de la langue cible (Louis Segond ou Segond 21 en français ; NIV ou ESV en anglais) quand tu la reconnais.
- Ne rajoute et ne retire jamais de sens : ni explication, ni commentaire, ni adoucissement, ni correction doctrinale.
- Garde les noms propres (personnes, lieux, églises) tels quels.
- Lignes courtes : au plus 200 caractères, idéalement une phrase courte.
- Réponds uniquement avec le JSON demandé.`;

export const TRANSLATION_SCHEMA = {
  type: 'object',
  properties: {
    translations: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          i: { type: 'integer' },
          text: { type: 'string' },
        },
        required: ['i', 'text'],
        additionalProperties: false,
      },
    },
  },
  required: ['translations'],
  additionalProperties: false,
};

const LANGUAGE_NAMES: Record<SubtitleLanguage, string> = {
  fr: 'français',
  en: 'anglais',
};
const BATCH_TRIES = 2;
const MAX_OUTPUT_TOKENS = 16_000;

/** Traduction par l'API Claude (SDK officiel) : sortie structurée, lots avec contexte, vérification stricte. */
@Injectable()
export class ClaudeSubtitleTranslator implements SubtitleTranslator {
  private readonly logger = new Logger(ClaudeSubtitleTranslator.name);
  private client?: Anthropic;

  constructor(private readonly config: ConfigService<Env, true>) {}

  isAvailable(): boolean {
    return Boolean(this.config.get('ANTHROPIC_API_KEY', { infer: true }));
  }

  private getClient(): Anthropic {
    this.client ??= new Anthropic({
      apiKey: this.config.get('ANTHROPIC_API_KEY', { infer: true }),
      maxRetries: 3,
      timeout: 5 * 60_000,
    });
    return this.client;
  }

  async translate(
    cues: Cue[],
    from: SubtitleLanguage,
    to: SubtitleLanguage,
  ): Promise<Cue[]> {
    if (!this.isAvailable()) {
      throw new SubtitleError(
        'La traduction n’est pas configurée sur le serveur.',
        false,
      );
    }
    const texts: string[] = [];
    for (const batch of makeBatches(cues.map((c) => c.text))) {
      texts.push(...(await this.translateBatch(batch, from, to)));
    }
    return applyTranslation(cues, texts);
  }

  private async translateBatch(
    batch: TranslationBatch,
    from: SubtitleLanguage,
    to: SubtitleLanguage,
  ): Promise<string[]> {
    let lastError: SubtitleError | undefined;
    for (let attempt = 1; attempt <= BATCH_TRIES; attempt++) {
      try {
        return checkTranslation(batch, await this.ask(batch, from, to));
      } catch (error) {
        if (error instanceof SubtitleError) {
          if (!error.retryable) throw error;
          lastError = error;
        } else if (error instanceof APIError) {
          throw this.fromApiError(error);
        } else {
          // Réponse invalide (nombre ou indices) : un nouvel essai, puis l'échec
          lastError = new SubtitleError(
            'La traduction automatique a renvoyé un résultat incohérent.',
          );
          this.logger.warn(
            `Traduction invalide (essai ${attempt}) : ${String(error)}`,
          );
        }
      }
    }
    throw lastError as SubtitleError;
  }

  /** Erreurs typées du SDK (pas de comparaison de messages). */
  private fromApiError(error: Error & { status?: number }): SubtitleError {
    this.logger.warn(`API Claude : ${error.status ?? '-'} ${error.name}`);
    if (error instanceof RateLimitError) {
      return new SubtitleError(
        'La traduction est momentanément saturée. Nouvel essai plus tard.',
      );
    }
    if (error instanceof APIConnectionError) {
      return new SubtitleError('Le service de traduction est injoignable.');
    }
    if (error instanceof InternalServerError) {
      return new SubtitleError(
        'Le service de traduction est momentanément indisponible.',
      );
    }
    return new SubtitleError(
      'La traduction automatique a été refusée par le service (configuration).',
      false,
    );
  }

  private async ask(
    batch: TranslationBatch,
    from: SubtitleLanguage,
    to: SubtitleLanguage,
  ): Promise<unknown> {
    const message = await this.getClient().beta.messages.create({
      model: this.config.get('SUBTITLES_TRANSLATION_MODEL', { infer: true }),
      max_tokens: MAX_OUTPUT_TOKENS,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: [
        {
          type: 'text',
          text: TRANSLATION_SYSTEM_PROMPT,
          cache_control: { type: 'ephemeral' },
        },
      ],
      output_config: {
        effort: 'low',
        format: { type: 'json_schema', schema: TRANSLATION_SCHEMA },
      },
      messages: [
        {
          role: 'user',
          content: JSON.stringify({
            source_language: LANGUAGE_NAMES[from],
            target_language: LANGUAGE_NAMES[to],
            context_before: batch.before,
            segments: batch.items,
            context_after: batch.after,
          }),
        },
      ],
    });
    if (message.stop_reason === 'refusal') {
      throw new SubtitleError(
        'Le service de traduction a refusé de traduire ce passage.',
      );
    }
    if (message.stop_reason === 'max_tokens') {
      throw new SubtitleError('La traduction d’un lot a été tronquée.');
    }
    const block = message.content.find((b) => b.type === 'text');
    if (!block || block.type !== 'text') {
      throw new SubtitleError('La traduction est vide.');
    }
    try {
      return (JSON.parse(block.text) as { translations?: unknown })
        .translations;
    } catch {
      throw new SubtitleError('La traduction n’est pas lisible.');
    }
  }
}
