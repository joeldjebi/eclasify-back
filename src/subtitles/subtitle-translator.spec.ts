import { ConfigService } from '@nestjs/config';
import { RateLimitError } from '@anthropic-ai/sdk';
import { ClaudeSubtitleTranslator } from './subtitle-translator';

const config = {
  get: (key: string) =>
    key === 'ANTHROPIC_API_KEY'
      ? 'test-key'
      : key === 'SUBTITLES_TRANSLATION_MODEL'
        ? 'claude-opus-5-5'
        : undefined,
} as unknown as ConfigService<never, true>;

const reply = (translations: unknown, stop_reason = 'end_turn') => ({
  stop_reason,
  content: [{ type: 'text', text: JSON.stringify({ translations }) }],
});

/** Traducteur dont le client du SDK est simulé : aucun appel réseau. */
function build(create: jest.Mock) {
  const translator = new ClaudeSubtitleTranslator(config);
  (translator as unknown as { client: unknown }).client = {
    beta: { messages: { create } },
  };
  return translator;
}

const cues = [
  { start: 0, end: 1, text: 'Jean 3:16' },
  { start: 1, end: 2, text: 'Le Saint-Esprit' },
];

describe('ClaudeSubtitleTranslator (SDK simulé)', () => {
  it('envoie la requête structurée avec repli serveur et prompt cachable', async () => {
    const create = jest.fn().mockResolvedValue(
      reply([
        { i: 0, text: 'John 3:16' },
        { i: 1, text: 'The Holy Spirit' },
      ]),
    );
    const out = await build(create).translate(cues, 'fr', 'en');
    expect(out.map((c) => c.text)).toEqual(['John 3:16', 'The Holy Spirit']);
    expect(out[1]).toMatchObject({ start: 1, end: 2 });
    const calls = create.mock.calls as unknown[][];
    const params = calls[0][0] as {
      system: Array<{ cache_control: unknown }>;
    };
    expect(params).toMatchObject({
      model: 'claude-opus-5-5',
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low', format: { type: 'json_schema' } },
    });
    expect(params.system[0].cache_control).toEqual({ type: 'ephemeral' });
  });

  it('retente une fois une réponse incohérente, puis réussit', async () => {
    const create = jest
      .fn()
      .mockResolvedValueOnce(reply([{ i: 0, text: 'seulement un' }]))
      .mockResolvedValueOnce(
        reply([
          { i: 0, text: 'A' },
          { i: 1, text: 'B' },
        ]),
      );
    const out = await build(create).translate(cues, 'fr', 'en');
    expect(out.map((c) => c.text)).toEqual(['A', 'B']);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('échoue après deux réponses incohérentes ou deux refus', async () => {
    const bad = jest.fn().mockResolvedValue(reply([]));
    await expect(build(bad).translate(cues, 'fr', 'en')).rejects.toThrow(
      /incohérent/,
    );
    expect(bad).toHaveBeenCalledTimes(2);
    const refusal = jest.fn().mockResolvedValue(reply([], 'refusal'));
    await expect(build(refusal).translate(cues, 'fr', 'en')).rejects.toThrow(
      /refusé/,
    );
  });

  it('classe les erreurs du SDK par type (limite de débit : à réessayer)', async () => {
    const create = jest
      .fn()
      .mockRejectedValue(
        new RateLimitError(429, {}, 'rate limited', new Headers()),
      );
    await expect(
      build(create).translate(cues, 'fr', 'en'),
    ).rejects.toMatchObject({ retryable: true });
  });
});
