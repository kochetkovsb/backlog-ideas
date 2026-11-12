import test from 'node:test';
import assert from 'node:assert/strict';
import { createCloudruReviewer, testIdea } from '../integrations/cloudru.js';

test('Cloud.ru sends only selected idea to official endpoint and validates result', async () => {
  const settings = { CLOUDRU_API_KEY: 'fake-test-key', CLOUDRU_MODEL: 'deepseek-ai/DeepSeek-V4-Pro' };
  const reviewer = createCloudruReviewer(settings, async (url, options) => {
    assert.equal(url, 'https://foundation-models.api.cloud.ru/v1/chat/completions');
    assert.equal(options.headers.Authorization, 'Bearer fake-test-key');
    assert.equal(options.redirect, 'error');
    const body = JSON.parse(options.body);
    assert.equal(body.model, settings.CLOUDRU_MODEL);
    assert.match(body.messages[1].content, /Quality Gate/);
    assert.equal(body.messages.length, 2);
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ score: 8, reasoning: 'Реализуемо.', conditions: 'Уточнить объём.' }) } }] }) };
  });
  assert.equal((await reviewer(testIdea)).score, 8);
});

test('Cloud.ru refuses another endpoint and missing credentials', () => {
  assert.throws(() => createCloudruReviewer({ CLOUDRU_BASE_URL: 'https://example.com' }));
  assert.throws(() => createCloudruReviewer({}));
});
