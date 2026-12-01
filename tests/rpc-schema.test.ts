import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { z } from 'zod';
import {
  defineReadTool,
  parseLlmJsonAs,
  parseRpcInput,
  ServiceError,
  ToolArgsError,
  validated,
  zDocId,
  zHttpUrl,
  zModelBaseUrl,
  zMultilineText,
  zMutableDocId,
  zPageNumber,
  zQuestionModel,
  zSecretKey,
  zSingleLine,
  zTargetLanguage
} from '../src/server/rpc-schema.js';
import { initialSettings, mergeSettings } from '../src/server/service-types.js';

describe('rpc-schema domain primitives and seams', () => {
  test('zSingleLine and zMultilineText enforce control-char and newline invariants', () => {
    const line = zSingleLine('title', 10);
    assert.equal(parseRpcInput(line, '  hello  '), 'hello');
    assert.throws(() => parseRpcInput(line, '   '), ServiceError);
    assert.throws(() => parseRpcInput(line, 'a\nb'), ServiceError);
    assert.throws(() => parseRpcInput(line, 'a\0b'), ServiceError);
    assert.throws(() => parseRpcInput(line, 'x'.repeat(11)), ServiceError);

    const multi = zMultilineText('glossary', 50);
    assert.equal(parseRpcInput(multi, 'a\r\nb\rc\td'), 'a\nb\nc\td');
    assert.throws(() => parseRpcInput(multi, 'bad\x07bell'), ServiceError);
  });

  test('zDocId, zMutableDocId, zHttpUrl, zModelBaseUrl, zPageNumber, zTargetLanguage, zSecretKey, zQuestionModel', () => {
    const validPdf = 'pdf-' + 'a'.repeat(64);
    assert.equal(parseRpcInput(zDocId, 'pagedattention'), 'pagedattention');
    assert.equal(parseRpcInput(zDocId, validPdf), validPdf);
    assert.equal(parseRpcInput(zMutableDocId, validPdf), validPdf);
    assert.throws(() => parseRpcInput(zMutableDocId, 'pagedattention'), ServiceError);
    assert.throws(() => parseRpcInput(zDocId, '../escape'), ServiceError);

    assert.equal(parseRpcInput(zHttpUrl, 'https://example.org/p'), 'https://example.org/p');
    assert.throws(() => parseRpcInput(zHttpUrl, 'https://u:p@example.org/'), ServiceError);
    assert.throws(() => parseRpcInput(zHttpUrl, 'javascript:alert(1)'), ServiceError);

    assert.equal(
      parseRpcInput(zModelBaseUrl, 'https://api.example.com/v1/chat/completions'),
      'https://api.example.com/v1'
    );
    assert.equal(
      parseRpcInput(zModelBaseUrl, 'http://127.0.0.1:8080/v1/'),
      'http://127.0.0.1:8080/v1'
    );
    assert.throws(() => parseRpcInput(zModelBaseUrl, 'http://remote.example/v1'), ServiceError);
    assert.throws(() => parseRpcInput(zModelBaseUrl, 'https://api.example.com/?q=1'), ServiceError);

    assert.equal(parseRpcInput(zPageNumber, 3), 3);
    assert.throws(() => parseRpcInput(zPageNumber, 0), ServiceError);
    assert.throws(() => parseRpcInput(zPageNumber, 1.5), ServiceError);

    assert.equal(parseRpcInput(zTargetLanguage, 'Japanese'), 'Japanese');
    assert.throws(() => parseRpcInput(zTargetLanguage, 'bad\nlang'), ServiceError);

    assert.equal(parseRpcInput(zSecretKey, 'sk-abc_123'), 'sk-abc_123');
    assert.throws(() => parseRpcInput(zSecretKey, 'has space'), ServiceError);
    assert.throws(() => parseRpcInput(zSecretKey, 'line1\nline2'), ServiceError);

    assert.deepEqual(
      parseRpcInput(zQuestionModel, { provider: 'dsh', model: 'm1', reasoningEffort: 'high' }),
      { provider: 'dsh', model: 'm1', reasoningEffort: 'high' }
    );
    assert.throws(() => parseRpcInput(zQuestionModel, { provider: 'dsh' }), ServiceError);
  });

  test('validated, parseLlmJsonAs, and defineReadTool enforce strict own-property schemas', async () => {
    const handler = validated(z.object({ n: zPageNumber }), ({ n }) => n * 2);
    assert.equal(handler({ n: 4 }), 8);
    assert.throws(() => handler(Object.create({ n: 4 })), ServiceError);

    const tags = z.object({ tags: z.array(z.string()) });
    assert.deepEqual(
      parseLlmJsonAs('prefix ```json\n{"tags":["kv"]}\n```', tags, { extractObject: true }),
      { tags: ['kv'] }
    );
    assert.equal(parseLlmJsonAs('{"tags":[123]}', tags), undefined);

    const tool = defineReadTool({
      name: 'demo_tool',
      description: 'Demo',
      title: 'Demo',
      schema: z.strictObject({
        query: zSingleLine('query', 50).describe('Query text'),
        limit: z.int().min(1).max(10).default(5)
      }),
      execute: async args => args
    });
    assert.equal('$schema' in tool.parameters, false);
    assert.equal(tool.parameters.additionalProperties, false);
    assert.deepEqual(await tool.execute({ query: '  kv  ' }), { query: 'kv', limit: 5 });
    await assert.rejects(() => tool.execute({ query: 'kv', extra: 1 }), ToolArgsError);
    await assert.rejects(() => tool.execute(Object.create({ query: 'kv' })), ToolArgsError);
  });

  test('mergeSettings preserves domain baseUrl errors and blocks nested/inherited prototype keys', () => {
    assert.throws(
      () => mergeSettings({ ...initialSettings }, { baseUrl: 'http://remote.example.com/v1' }),
      /Use HTTPS or loopback HTTP/
    );
    assert.throws(
      () => mergeSettings({ ...initialSettings }, { baseUrl: 'https://u:p@example.com/v1' }),
      /without embedded credentials/
    );
    assert.equal(
      mergeSettings({ ...initialSettings, baseUrl: 'https://a.example/v1' }, { baseUrl: '' })
        .baseUrl,
      initialSettings.baseUrl
    );
    assert.throws(
      () =>
        mergeSettings(
          { ...initialSettings },
          { questionModel: Object.create({ provider: 'evil', model: 'm' }) }
        ),
      ServiceError
    );
    const inheritedClear = Object.create({ clearApiKey: true }) as Record<string, unknown>;
    assert.equal(
      mergeSettings({ ...initialSettings, apiKey: 'sk-keep' }, inheritedClear).apiKey,
      'sk-keep'
    );
  });
});
