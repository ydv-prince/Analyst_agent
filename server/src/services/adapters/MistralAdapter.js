import { BaseAdapter } from './BaseAdapter.js';
import { InferenceError } from './InferenceError.js';

const MISTRAL_API_URL = 'https://api.mistral.ai/v1/chat/completions';

/**
 * Adapter for Mistral AI chat completions.
 * Uses native fetch with Bearer token authentication and guarded request lifecycle.
 */
export class MistralAdapter extends BaseAdapter {
  constructor(config = {}) {
    super('mistral', config);
  }

  async generateCompletion(request, options) {
    const {
      apiKey,
      resolvedModel,
      combinedSystemInstruction,
      chatMessages,
      temperature,
      maxTokens,
      timeoutMs,
      providerOptions
    } = this.normalizeRequest(request, options);

    // Format messages: prepend combined system instruction if present
    const formattedMessages = [];
    if (combinedSystemInstruction) {
      formattedMessages.push({
        role: 'system',
        content: combinedSystemInstruction
      });
    }
    formattedMessages.push(...chatMessages);

    const payload = {
      model: resolvedModel,
      messages: formattedMessages
    };

    if (temperature !== undefined) {
      payload.temperature = temperature;
    }
    if (maxTokens !== undefined) {
      payload.max_tokens = maxTokens;
    }
    if (providerOptions.safe_prompt !== undefined) {
      payload.safe_prompt = providerOptions.safe_prompt;
    }
    if (providerOptions.random_seed !== undefined) {
      payload.random_seed = providerOptions.random_seed;
    }

    const data = await this.executeHttpRequest(
      MISTRAL_API_URL,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`
        },
        body: JSON.stringify(payload)
      },
      timeoutMs,
      apiKey
    );

    // Structural validation of provider response
    if (!data || typeof data !== 'object') {
      throw InferenceError.malformedResponse(this.provider, apiKey);
    }
    if (!Array.isArray(data.choices) || data.choices.length === 0) {
      throw InferenceError.malformedResponse(this.provider, apiKey);
    }

    const choice = data.choices[0];
    if (!choice || typeof choice !== 'object') {
      throw InferenceError.malformedResponse(this.provider, apiKey);
    }

    const rawText = choice.message?.content;
    const validatedText = this.validateGeneratedText(rawText, apiKey);

    return this.buildNormalizedResponse({
      model: data.model || resolvedModel,
      text: validatedText,
      finishReason: choice.finish_reason,
      usage: {
        promptTokens: data.usage?.prompt_tokens,
        completionTokens: data.usage?.completion_tokens,
        totalTokens: data.usage?.total_tokens
      },
      safeMetadata: {
        id: data.id || undefined
      }
    });
  }
}

export default MistralAdapter;
