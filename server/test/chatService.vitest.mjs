import { describe, it, expect } from 'vitest';
import { resolveProvider, resolveModel } from '../src/services/chatService.js';
import { selectBoundedHistory } from '../src/controllers/chatController.js';

describe('chatService.resolveProvider', () => {
  it('normalizes an explicit provider from body', () => {
    expect(resolveProvider({ body: { provider: ' OpenAI ' }, session: { provider: 'mistral' } }))
      .toEqual({ provider: 'openai' });
  });

  it('falls back to saved session provider when body omits provider', () => {
    expect(resolveProvider({ body: {}, session: { provider: 'anthropic' } }))
      .toEqual({ provider: 'anthropic' });
  });

  it('returns MISSING_PROVIDER when both body and session omit provider', () => {
    const res = resolveProvider({ body: {}, session: { provider: null } });
    expect(res.error?.code).toBe('MISSING_PROVIDER');
    expect(res.error?.status).toBe(400);
  });

  it('returns UNSUPPORTED_PROVIDER for unknown provider names', () => {
    const res = resolveProvider({ body: { provider: 'cohere' }, session: {} });
    expect(res.error?.code).toBe('UNSUPPORTED_PROVIDER');
    expect(res.error?.status).toBe(400);
  });
});

describe('chatService.resolveModel', () => {
  it('accepts an explicit compatible model', () => {
    expect(
      resolveModel({
        body: { model: 'gpt-4o-mini' },
        session: { provider: 'openai', model: 'gpt-4o' },
        selectedProvider: 'openai'
      })
    ).toEqual({ model: 'gpt-4o-mini' });
  });

  it('rejects cross-provider model mismatches with CONFIG_ERROR', () => {
    const res = resolveModel({
      body: { model: 'mistral-large-latest' },
      session: { provider: 'openai' },
      selectedProvider: 'openai'
    });
    expect(res.error?.code).toBe('CONFIG_ERROR');
    expect(res.error?.status).toBe(400);
  });

  it('ignores incompatible saved session model when request omits model', () => {
    expect(
      resolveModel({
        body: {},
        session: { provider: 'openai', model: 'mistral-large-latest' },
        selectedProvider: 'openai'
      })
    ).toEqual({ model: undefined });
  });

  it('reuses compatible saved session model when request omits model', () => {
    expect(
      resolveModel({
        body: {},
        session: { provider: 'openai', model: 'gpt-4o' },
        selectedProvider: 'openai'
      })
    ).toEqual({ model: 'gpt-4o' });
  });
});

describe('chatController.selectBoundedHistory', () => {
  it('caps history to maxMessages and keeps chronological order', () => {
    const msgs = [
      { role: 'user', content: 'u1' },
      { role: 'assistant', content: 'a1' },
      { role: 'user', content: 'u2' },
      { role: 'assistant', content: 'a2' },
      { role: 'user', content: 'u3' }
    ];
    expect(selectBoundedHistory(msgs, { maxMessages: 3, maxChars: 1000 })).toEqual([
      { role: 'user', content: 'u2' },
      { role: 'assistant', content: 'a2' },
      { role: 'user', content: 'u3' }
    ]);
  });

  it('drops leading orphaned assistant turn when followed by user turn', () => {
    const msgs = [
      { role: 'user', content: 'u1' },
      { role: 'assistant', content: 'a1' },
      { role: 'user', content: 'u2' }
    ];
    expect(selectBoundedHistory(msgs, { maxMessages: 2, maxChars: 1000 })).toEqual([
      { role: 'user', content: 'u2' }
    ]);
  });

  it('always retains newest prompt even if it exceeds maxChars alone', () => {
    const msgs = [
      { role: 'user', content: '1234567890' },
      { role: 'assistant', content: '1234567890' },
      { role: 'user', content: 'newest-prompt-exceeds-budget-alone' }
    ];
    expect(selectBoundedHistory(msgs, { maxMessages: 10, maxChars: 15 })).toEqual([
      { role: 'user', content: 'newest-prompt-exceeds-budget-alone' }
    ]);
  });
});
