#!/usr/bin/env node
'use strict';

const assert = require('assert');
const {
  MARKER,
  gradeFromScore,
  buildPrCommentBody,
  postOrUpdatePrComment,
} = require('../scripts/post-pr-comment');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

async function main() {
  await test('gradeFromScore maps thresholds cleanly', () => {
    assert.strictEqual(gradeFromScore(95), 'A+');
    assert.strictEqual(gradeFromScore(86), 'A');
    assert.strictEqual(gradeFromScore(78), 'B');
    assert.strictEqual(gradeFromScore(68), 'C');
    assert.strictEqual(gradeFromScore(52), 'D');
    assert.strictEqual(gradeFromScore(30), 'F');
  });

  await test('buildPrCommentBody renders marker, badge, dimensions, and check links', () => {
    const body = buildPrCommentBody(
      {
        total_score: 84,
        dimensions: {
          findability: { score: 9.0 },
          instructions: { score: 8.5 },
          workability: { score: 8.0 },
          continuity: { score: 7.5 },
          safety: { score: 9.2 },
          harness: { score: 8.2 },
        },
      },
      {
        items: [
          { check_id: 'i7', title: 'Entry file exceeds 40,000-char truncation budget' },
          { check_id: 'S2', title: 'Pin GitHub Actions to full commit SHAs' },
        ],
      },
      '0xmariowu/AgentLint',
    );
    assert(body.startsWith(MARKER));
    assert(body.includes('84/100 (B)'));
    const extractedUrls = new Set();
    for (const match of body.matchAll(/\((https:\/\/[^\s)]+)\)/g)) {
      const parsed = new URL(match[1]);
      extractedUrls.add(`${parsed.origin}${parsed.pathname}`);
    }
    assert(extractedUrls.has('https://agentlint-badge.autosearch-dev.workers.dev/badge/0xmariowu/AgentLint.svg'));
    assert(extractedUrls.has('https://www.agentlint.app/0xmariowu/AgentLint'));
    assert(extractedUrls.has('https://www.agentlint.app/checks/I7/'));
    assert(extractedUrls.has('https://www.agentlint.app/checks/S2/'));
    assert(extractedUrls.has('https://www.agentlint.app/check/'));
    assert(extractedUrls.has('https://www.agentlint.app/convert/'));
    assert(extractedUrls.has('https://www.agentlint.app/generate/'));
  });

  await test('postOrUpdatePrComment updates existing marker comment via PATCH', async () => {
    const calls = [];
    const mockFetch = async (url, opts) => {
      calls.push({ url, method: opts.method });
      if (opts.method === 'GET') {
        return { ok: true, status: 200, json: async () => [{ id: 99, body: `${MARKER}\nold` }] };
      }
      return { ok: true, status: 200, json: async () => ({ id: 99 }) };
    };
    const res = await postOrUpdatePrComment({
      token: 'dummy-test-token',
      repo: '0xmariowu/AgentLint',
      prNumber: 42,
      body: `${MARKER}\nnew`,
      fetchImpl: mockFetch,
    });
    assert.strictEqual(res.status, 'updated');
    assert.strictEqual(calls.length, 2);
    assert.strictEqual(calls[1].method, 'PATCH');
    assert(calls[1].url.endsWith('/issues/comments/99'));
  });

  await test('postOrUpdatePrComment fails open on 403 read-only fork token', async () => {
    const mockFetch = async () => ({ ok: false, status: 403, json: async () => ({}) });
    const res = await postOrUpdatePrComment({
      token: 'dummy-test-token',
      repo: '0xmariowu/AgentLint',
      prNumber: 42,
      body: `${MARKER}\nnew`,
      fetchImpl: mockFetch,
    });
    assert.strictEqual(res.status, 'skipped');
    assert.strictEqual(res.reason, 'list-http-403');
  });

  await test('postOrUpdatePrComment paginates past 100 comments and ignores quoted markers', async () => {
    const calls = [];
    const page1 = Array.from({ length: 100 }, (_, i) => ({
      id: i + 1,
      body: i === 5 ? `Discussing ${MARKER} inside a quote` : `comment ${i}`,
    }));
    const page2 = [{ id: 105, body: `${MARKER}\nexisting bot comment` }];
    const mockFetch = async (url, opts) => {
      calls.push({ url, method: opts.method });
      const pageParam = new URL(url).searchParams.get('page');
      if (opts.method === 'GET' && pageParam === '1') {
        return { ok: true, status: 200, json: async () => page1 };
      }
      if (opts.method === 'GET' && pageParam === '2') {
        return { ok: true, status: 200, json: async () => page2 };
      }
      return { ok: true, status: 200, json: async () => ({ id: 105 }) };
    };
    const res = await postOrUpdatePrComment({
      token: 'dummy-test-token',
      repo: '0xmariowu/AgentLint',
      prNumber: 42,
      body: `${MARKER}\nupdated`,
      fetchImpl: mockFetch,
    });
    assert.strictEqual(res.status, 'updated');
    assert.strictEqual(calls.length, 3);
    assert.strictEqual(calls[2].method, 'PATCH');
    assert(calls[2].url.endsWith('/issues/comments/105'));
  });

  console.log(`${passed}/5 tests passed`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
