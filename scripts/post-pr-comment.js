#!/usr/bin/env node
'use strict';

const fs = require('fs');

const MARKER = '<!-- agentlint-pr-comment -->';
const SITE_ORIGIN = 'https://www.agentlint.app';
const BADGE_ORIGIN = 'https://agentlint-badge.autosearch-dev.workers.dev';

function gradeFromScore(score) {
  const n = Number(score) || 0;
  if (n >= 92) return 'A+';
  if (n >= 85) return 'A';
  if (n >= 76) return 'B';
  if (n >= 65) return 'C';
  if (n >= 50) return 'D';
  return 'F';
}

function sanitizeRepoSlug(raw) {
  const cleaned = String(raw || '').trim();
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(cleaned) ? cleaned : '';
}

function buildPrCommentBody(scores, plan, repoSlug) {
  const totalScore = Math.round(Number(scores?.total_score ?? 0));
  const grade = gradeFromScore(totalScore);
  const slug = sanitizeRepoSlug(repoSlug);

  const dimOrder = [
    ['findability', 'Findability'],
    ['instructions', 'Instructions'],
    ['workability', 'Workability'],
    ['continuity', 'Continuity'],
    ['safety', 'Safety'],
    ['harness', 'Harness'],
  ];

  const dimRows = dimOrder
    .map(([key, label]) => {
      const dim = scores?.dimensions?.[key];
      const val = typeof dim?.score === 'number' ? `${dim.score.toFixed(1)} / 10` : 'n/a';
      return `| ${label} | ${val} |`;
    })
    .join('\n');

  const items = Array.isArray(plan?.items) ? plan.items : [];
  const topItems = items.slice(0, 6);
  const findingsSection = topItems.length
    ? [
        '### Top Findings',
        '',
        ...topItems.map((item) => {
          const rawId = String(item.check_id || item.check || item.id || '').trim();
          const id = rawId.toUpperCase();
          const title = String(item.title || item.name || item.summary || item.message || 'Check needs attention').trim();
          const link = /^[A-Z]{1,2}\d+$/.test(id) ? `[**${id}**](${SITE_ORIGIN}/checks/${id}/)` : `**${rawId || 'Check'}**`;
          return `- ${link}: ${title}`;
        }),
      ].join('\n')
    : 'All deterministic core harness checks passed with no remediation items.';

  const badgeLine = slug
    ? `[![AgentLint Score](${BADGE_ORIGIN}/badge/${slug}.svg)](${SITE_ORIGIN}/${slug})`
    : `[![AgentLint Checked](${SITE_ORIGIN}/badge/agentlint-checked.svg)](${SITE_ORIGIN}/check/)`;

  const liveAuditLink = slug ? `[Inspect Live Audit](${SITE_ORIGIN}/${slug}) · ` : '';

  return [
    MARKER,
    `## AgentLint Harness Audit: **${totalScore}/100 (${grade})**`,
    '',
    badgeLine,
    '',
    '| Dimension | Score |',
    '| --- | ---: |',
    dimRows,
    '',
    findingsSection,
    '',
    '<details>',
    '<summary>Add this live score badge to your README</summary>',
    '',
    '```markdown',
    badgeLine,
    '```',
    '',
    '</details>',
    '',
    `<sub>${liveAuditLink}[Free Online Linter](${SITE_ORIGIN}/check/) · [Config Converter](${SITE_ORIGIN}/convert/) · [CLAUDE.md Generator](${SITE_ORIGIN}/generate/) · [58 Checks](${SITE_ORIGIN}/checks/) · Powered by [AgentLint](https://github.com/0xmariowu/AgentLint)</sub>`,
  ].join('\n');
}

async function postOrUpdatePrComment({ token, repo, prNumber, body, apiBase = 'https://api.github.com', fetchImpl = globalThis.fetch }) {
  if (!token || !repo || !prNumber) {
    return { status: 'skipped', reason: 'missing-context' };
  }
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json',
    'User-Agent': 'AgentLint-Action',
  };

  let existing = null;
  for (let page = 1; page <= 10; page += 1) {
    const listUrl = `${apiBase}/repos/${repo}/issues/${prNumber}/comments?per_page=100&page=${page}`;
    const listRes = await fetchImpl(listUrl, { method: 'GET', headers });
    if (!listRes.ok) {
      return { status: 'skipped', reason: `list-http-${listRes.status}` };
    }
    const comments = await listRes.json();
    if (!Array.isArray(comments) || comments.length === 0) break;
    existing = comments.find((c) => typeof c?.body === 'string' && c.body.trimStart().startsWith(MARKER)) || null;
    if (existing || comments.length < 100) break;
  }

  const targetUrl = existing
    ? `${apiBase}/repos/${repo}/issues/comments/${existing.id}`
    : `${apiBase}/repos/${repo}/issues/${prNumber}/comments`;
  const method = existing ? 'PATCH' : 'POST';

  const writeRes = await fetchImpl(targetUrl, {
    method,
    headers,
    body: JSON.stringify({ body }),
  });

  if (!writeRes.ok) {
    return { status: 'skipped', reason: `write-http-${writeRes.status}` };
  }

  return { status: existing ? 'updated' : 'created' };
}

function readPrNumberFromEvent(eventPath) {
  if (!eventPath || !fs.existsSync(eventPath)) return null;
  try {
    const evt = JSON.parse(fs.readFileSync(eventPath, 'utf8'));
    return evt?.pull_request?.number ?? evt?.issue?.number ?? null;
  } catch {
    return null;
  }
}

async function main() {
  const [scoresPath, planPath] = process.argv.slice(2);
  if (!scoresPath || !planPath) {
    console.log('::notice::AgentLint PR comment skipped (missing score/plan paths).');
    return;
  }

  const prNumber = Number(process.env.GITHUB_PR_NUMBER) || readPrNumberFromEvent(process.env.GITHUB_EVENT_PATH);
  const repo = sanitizeRepoSlug(process.env.GITHUB_REPOSITORY);
  const token = process.env.GITHUB_TOKEN || '';

  if (!prNumber || !repo || !token) {
    console.log('::notice::AgentLint PR comment skipped (not a writable pull_request context).');
    return;
  }

  try {
    const scores = JSON.parse(fs.readFileSync(scoresPath, 'utf8'));
    const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
    const body = buildPrCommentBody(scores, plan, repo);
    const result = await postOrUpdatePrComment({ token, repo, prNumber, body });
    console.log(`::notice::AgentLint PR comment ${result.status}${result.reason ? ` (${result.reason})` : ''}.`);
  } catch (err) {
    console.log(`::notice::AgentLint PR comment skipped (${err instanceof Error ? err.message : 'unexpected error'}).`);
  }
}

if (require.main === module) {
  main().catch(() => process.exit(0));
}

module.exports = {
  MARKER,
  gradeFromScore,
  buildPrCommentBody,
  postOrUpdatePrComment,
  readPrNumberFromEvent,
};
