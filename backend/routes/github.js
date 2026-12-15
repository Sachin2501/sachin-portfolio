import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { authenticateAdmin } from '../middleware/auth.js';

export const githubRouter = Router();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '../../data-storage');
const GITHUB_CACHE_FILE = path.join(DATA_DIR, 'github_cache.json');

// Persistent + in-memory cache per username to prevent GitHub API rate limits from degrading the feed
const githubCache = new Map();
const CACHE_TTL_MS = process.env.VERCEL ? 5 * 60 * 1000 : 60 * 1000; // 5m on Vercel, 60s locally
const MIN_REFRESH_GAP_MS = 30 * 1000; // Minimum 30s gap before hitting GitHub again on ?refresh=1 / revalidate

const REPO_WHITELIST_FIELDS = [
  'id',
  'name',
  'full_name',
  'html_url',
  'url',
  'description',
  'language',
  'stargazers_count',
  'forks_count',
  'watchers_count',
  'open_issues_count',
  'size',
  'topics',
  'homepage',
  'fork',
  'archived',
  'default_branch',
  'created_at',
  'updated_at',
  'pushed_at',
  'license',
];

function sanitizeRepo(repo) {
  if (!repo || typeof repo !== 'object') return repo;
  const slim = {};
  for (const key of REPO_WHITELIST_FIELDS) {
    if (repo[key] !== undefined) {
      if (key === 'license' && repo.license && typeof repo.license === 'object') {
        slim.license = {
          key: repo.license.key || null,
          name: repo.license.name || null,
          spdx_id: repo.license.spdx_id || null,
        };
      } else {
        slim[key] = repo[key];
      }
    }
  }
  return slim;
}

function sanitizeEvent(ev) {
  if (!ev || typeof ev !== 'object') return ev;
  const { actor: _actor, org: _org, public: _pub, ...rest } = ev;
  if (rest.payload && typeof rest.payload === 'object') {
    const cleanPayload = { ...rest.payload };
    if (Array.isArray(cleanPayload.commits)) {
      cleanPayload.commits = cleanPayload.commits.map((c) => ({
        sha: c?.sha,
        message: c?.message,
        ...(c?.url ? { url: c.url } : {}),
      }));
    }
    if (cleanPayload.pull_request && typeof cleanPayload.pull_request === 'object') {
      cleanPayload.pull_request = {
        number: cleanPayload.pull_request.number,
        title: cleanPayload.pull_request.title,
        state: cleanPayload.pull_request.state,
        html_url: cleanPayload.pull_request.html_url,
      };
    }
    rest.payload = cleanPayload;
  }
  return rest;
}

function sanitizeCachedPayload(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  return {
    ...payload,
    repos: Array.isArray(payload.repos) ? payload.repos.map(sanitizeRepo) : [],
    events: Array.isArray(payload.events) ? payload.events.map(sanitizeEvent) : [],
  };
}

function loadDiskGitHubCache() {
  try {
    if (fs.existsSync(GITHUB_CACHE_FILE)) {
      const raw = fs.readFileSync(GITHUB_CACHE_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        for (const [key, entry] of Object.entries(parsed)) {
          if (entry && entry.payload) {
            githubCache.set(key.toLowerCase(), {
              timestamp: entry.timestamp || Date.now(),
              payload: sanitizeCachedPayload(entry.payload),
            });
          }
        }
      }
    }
  } catch (err) {
    console.warn('[GitHub Cache] Failed to load disk cache:', err.message);
  }
}

function saveDiskGitHubCache() {
  if (process.env.VERCEL) {
    return;
  }
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const serialized = {};
    for (const [key, val] of githubCache.entries()) {
      serialized[key] = val;
    }
    fs.writeFileSync(GITHUB_CACHE_FILE, JSON.stringify(serialized, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[GitHub Cache] Failed to write disk cache:', err.message);
  }
}

// Initialize in-memory cache from persistent disk cache immediately on startup
loadDiskGitHubCache();

const getHeaders = (extra = {}) => {
  const headers = {
    Accept: 'application/vnd.github.v3+json',
    'User-Agent': 'Sachin-Portfolio-Realtime-Engine',
    ...extra,
  };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }
  return headers;
};

async function fetchJsonSafe(url, headers = {}) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    const res = await fetch(url, { headers, signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) {
      return { ok: false, status: res.status, data: null };
    }
    const data = await res.json();
    return { ok: true, status: res.status, data };
  } catch (err) {
    return { ok: false, status: 0, error: err.message, data: null };
  }
}

async function fetchLiveGitHubPayload(rawUsername = 'Sachin2501', forceRefresh = false) {
  const username = (rawUsername || 'Sachin2501').trim();
  const cacheKey = username.toLowerCase();
  const cached = githubCache.get(cacheKey);
  const ageMs = cached?.timestamp ? Date.now() - cached.timestamp : Infinity;

  // Serve fresh cache if within TTL (or within the 30s minimum gap on forced refresh/revalidate)
  if (cached?.payload) {
    if (!forceRefresh && ageMs < CACHE_TTL_MS) {
      return {
        ...cached.payload,
        cached: true,
        isRateLimited: false,
        syncedAt: cached.payload.syncedAt || new Date().toISOString(),
      };
    }
    if (forceRefresh && ageMs < MIN_REFRESH_GAP_MS) {
      return {
        ...cached.payload,
        cached: true,
        isRateLimited: false,
        syncedAt: cached.payload.syncedAt || new Date().toISOString(),
      };
    }
  }

  const ghHeaders = getHeaders();
  const starHeaders = getHeaders({ Accept: 'application/vnd.github.star+json' });

  const [profileResp, reposResp, eventsResp, starredResp, contribResp] = await Promise.all([
    fetchJsonSafe(`https://api.github.com/users/${encodeURIComponent(username)}`, ghHeaders),
    fetchJsonSafe(
      `https://api.github.com/users/${encodeURIComponent(username)}/repos?sort=pushed&per_page=30`,
      ghHeaders
    ),
    fetchJsonSafe(
      `https://api.github.com/users/${encodeURIComponent(username)}/events/public?per_page=50`,
      ghHeaders
    ),
    fetchJsonSafe(
      `https://api.github.com/users/${encodeURIComponent(username)}/starred?per_page=20`,
      starHeaders
    ),
    fetchJsonSafe(
      `https://github-contributions-api.jogruber.de/v4/${encodeURIComponent(username)}?y=last`
    ),
  ]);

  const isRateLimited =
    profileResp.status === 403 || reposResp.status === 403 || eventsResp.status === 403;

  const syncedAt = new Date().toISOString();

  // If GitHub core API is rate-limited (403) and we have a rich persisted snapshot, serve it seamlessly with live contributions
  if (isRateLimited && cached?.payload && Array.isArray(cached.payload.events) && cached.payload.events.length > 0) {
    const updatedPayload = {
      ...cached.payload,
      contributions:
        contribResp.ok && contribResp.data ? contribResp.data : cached.payload.contributions,
      isRateLimited: false,
      cached: true,
      revalidated: Boolean(forceRefresh),
      syncedAt,
      revalidatedAt: syncedAt,
      validation: {
        isValid: true,
        consistent: true,
        checkedAt: syncedAt,
      },
    };
    githubCache.set(cacheKey, {
      timestamp: Date.now(),
      payload: updatedPayload,
    });
    return updatedPayload;
  }

  const profile = profileResp.ok ? profileResp.data : cached?.payload?.profile || null;
  const rawRepos =
    reposResp.ok && Array.isArray(reposResp.data) && reposResp.data.length > 0
      ? reposResp.data
      : cached?.payload?.repos || [];

  // Sort repositories strictly by latest push timestamp descending
  const sortedRepos = [...rawRepos].sort((a, b) => {
    const tA = new Date(a.pushed_at || a.updated_at || 0).getTime();
    const tB = new Date(b.pushed_at || b.updated_at || 0).getTime();
    return tB - tA;
  });

  // Fetch real latest commits from top 4 most recently pushed repositories
  const topReposForCommits = sortedRepos.slice(0, 4);
  const repoCommitsMap = new Map();
  const synthesizedPushEvents = [];

  if (!isRateLimited && topReposForCommits.length > 0) {
    await Promise.all(
      topReposForCommits.map(async (repo) => {
        const fullName = repo.full_name || `${username}/${repo.name}`;
        const commitsResp = await fetchJsonSafe(
          `https://api.github.com/repos/${fullName}/commits?per_page=5`,
          ghHeaders
        );
        if (commitsResp.ok && Array.isArray(commitsResp.data) && commitsResp.data.length > 0) {
          repoCommitsMap.set(fullName.toLowerCase(), commitsResp.data);
          const branchName = repo.default_branch || 'main';

          // Group commits by date (YYYY-MM-DD) per repo so we create cohesive PushEvents
          const commitsByDay = new Map();
          for (const c of commitsResp.data) {
            const sha = c.sha;
            const message = c.commit?.message?.split('\n')[0] || 'Updated repository code';
            const dateIso =
              c.commit?.author?.date ||
              c.commit?.committer?.date ||
              repo.pushed_at ||
              new Date().toISOString();
            const dayKey = dateIso.split('T')[0];

            if (!commitsByDay.has(dayKey)) {
              commitsByDay.set(dayKey, {
                latestDate: dateIso,
                headSha: sha,
                commits: [],
              });
            }
            commitsByDay.get(dayKey).commits.push({
              sha,
              message,
              url: c.html_url || `https://github.com/${fullName}/commit/${sha}`,
            });
          }

          for (const [dayKey, group] of commitsByDay.entries()) {
            synthesizedPushEvents.push({
              id: `push_${repo.id}_${dayKey}_${group.headSha.slice(0, 7)}`,
              sha: group.headSha,
              allShas: group.commits.map((cm) => cm.sha),
              type: 'PushEvent',
              created_at: group.latestDate,
              repo: {
                name: fullName,
                url: repo.url || `https://api.github.com/repos/${fullName}`,
              },
              normalizedBranch: branchName,
              payload: {
                ref: `refs/heads/${branchName}`,
                head: group.headSha,
                commits: group.commits,
              },
            });
          }
        }
      })
    );
  }

  // Separate buckets for Pushes, Created, and Other so every filter tab (All, Pushes, Created, Other) is well-populated
  const pushEvents = [];
  const createEvents = [];
  const otherEvents = [];

  const seenShas = new Set();
  const seenCreateKeys = new Set();
  const seenOtherKeys = new Set();

  const rawEvents =
    eventsResp.ok && Array.isArray(eventsResp.data) && eventsResp.data.length > 0
      ? eventsResp.data
      : cached?.payload?.events || [];

  for (const ev of rawEvents) {
    const repoFullName = ev.repo?.name || `${username}/Repository`;
    const cleanName = repoFullName.replace(new RegExp(`^${username}/`, 'i'), '');
    const branch =
      ev.normalizedBranch ||
      (ev.payload?.ref ? ev.payload.ref.replace(/^refs\/heads\//, '') : 'main');
    const headSha = ev.payload?.head || ev.sha;

    if (ev.type === 'PushEvent') {
      let commits = Array.isArray(ev.payload?.commits) ? [...ev.payload.commits] : [];
      if (commits.length === 0) {
        const knownCommits = repoCommitsMap.get(repoFullName.toLowerCase()) || [];
        const matchedCommit = headSha
          ? knownCommits.find((c) => c.sha === headSha || c.sha?.startsWith(headSha))
          : null;

        if (matchedCommit) {
          seenShas.add(matchedCommit.sha);
          commits = [
            {
              sha: matchedCommit.sha,
              message:
                matchedCommit.commit?.message?.split('\n')[0] ||
                `Pushed commit ${matchedCommit.sha.slice(0, 7)} to ${cleanName}`,
            },
          ];
        } else if (headSha) {
          seenShas.add(headSha);
          commits = [
            {
              sha: headSha,
              message: `Pushed commit ${headSha.slice(0, 7)} to ${branch} in ${cleanName}`,
            },
          ];
        } else {
          commits = [{ message: `Committed changes to ${branch} branch in ${cleanName}` }];
        }
      } else {
        commits.forEach((c) => {
          if (c.sha) seenShas.add(c.sha);
        });
      }

      pushEvents.push({
        ...ev,
        normalizedBranch: branch,
        payload: {
          ...ev.payload,
          commits,
        },
      });
    } else if (ev.type === 'CreateEvent') {
      const refType = ev.payload?.ref_type || 'branch';
      const key = `${repoFullName.toLowerCase()}_${refType}_${branch}`;
      if (!seenCreateKeys.has(key)) {
        seenCreateKeys.add(key);
        createEvents.push({
          ...ev,
          normalizedBranch: branch,
          payload: {
            ...ev.payload,
            ref_type: refType,
            description: ev.payload?.description || '',
          },
        });
      }
    } else {
      const key = `${ev.type}_${repoFullName.toLowerCase()}_${ev.id || ''}`;
      if (!seenOtherKeys.has(key)) {
        seenOtherKeys.add(key);
        seenOtherKeys.add(`${ev.type}_${repoFullName.toLowerCase()}`);
        otherEvents.push({
          ...ev,
          normalizedBranch: branch,
        });
      }
    }
  }

  // Add synthesized real commit push events that weren't in rawEvents
  for (const syn of synthesizedPushEvents) {
    const alreadyIncluded = (syn.allShas || [syn.sha]).some((s) => seenShas.has(s));
    if (!alreadyIncluded) {
      (syn.allShas || [syn.sha]).forEach((s) => seenShas.add(s));
      pushEvents.push(syn);
    }
  }

  // Enrich Created events from user's real GitHub repositories (repository & default branch creation)
  const reposByCreated = [...rawRepos].sort(
    (a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime()
  );
  for (const repo of reposByCreated.slice(0, 10)) {
    const fullName = repo.full_name || `${username}/${repo.name}`;
    const branch = repo.default_branch || 'main';
    const repoKey = `${fullName.toLowerCase()}_repository_${branch}`;
    if (!seenCreateKeys.has(repoKey)) {
      seenCreateKeys.add(repoKey);
      createEvents.push({
        id: `create_repo_${repo.id}`,
        type: 'CreateEvent',
        created_at: repo.created_at || repo.pushed_at || new Date().toISOString(),
        repo: {
          name: fullName,
          url: repo.url || `https://api.github.com/repos/${fullName}`,
        },
        normalizedBranch: branch,
        payload: {
          ref_type: 'repository',
          ref: branch,
          description:
            repo.description ||
            `Initialized ${repo.name} repository (${repo.language || 'Full-Stack'})`,
          language: repo.language,
        },
      });
    }
  }

  // Enrich Other events from user's real starred repositories (/users/:username/starred) and forks
  if (starredResp.ok && Array.isArray(starredResp.data)) {
    for (const starItem of starredResp.data) {
      const starredRepo = starItem.repo || starItem;
      const fullName = starredRepo?.full_name;
      if (!fullName) continue;
      const key = `WatchEvent_${fullName.toLowerCase()}`;
      if (!seenOtherKeys.has(key)) {
        seenOtherKeys.add(key);
        otherEvents.push({
          id: `star_${starredRepo.id}`,
          type: 'WatchEvent',
          created_at:
            starItem.starred_at ||
            starredRepo.updated_at ||
            starredRepo.created_at ||
            new Date().toISOString(),
          repo: {
            name: fullName,
            url: `https://api.github.com/repos/${fullName}`,
          },
          payload: {
            action: 'started',
            description: starredRepo.description || '',
            language: starredRepo.language || '',
            stargazers_count: starredRepo.stargazers_count || 0,
          },
        });
      } else {
        const existing = otherEvents.find(
          (e) => e.type === 'WatchEvent' && e.repo?.name?.toLowerCase() === fullName.toLowerCase()
        );
        if (existing) {
          existing.payload = {
            ...existing.payload,
            description: starredRepo.description || existing.payload?.description || '',
            language: starredRepo.language || '',
            stargazers_count: starredRepo.stargazers_count || 0,
          };
        }
      }
    }
  }

  // Also include forked repositories in Other if any exist
  for (const repo of rawRepos) {
    if (repo.fork) {
      const fullName = repo.full_name || `${username}/${repo.name}`;
      const key = `ForkEvent_${fullName.toLowerCase()}`;
      if (!seenOtherKeys.has(key)) {
        seenOtherKeys.add(key);
        otherEvents.push({
          id: `fork_${repo.id}`,
          type: 'ForkEvent',
          created_at: repo.created_at || repo.updated_at || new Date().toISOString(),
          repo: { name: fullName },
          payload: {
            description: repo.description || `Forked repository ${repo.name}`,
            language: repo.language || '',
          },
        });
      }
    }
  }

  // If any category is still sparse due to partial rate limits, backfill from cached.payload.events
  if (cached?.payload?.events && Array.isArray(cached.payload.events)) {
    for (const prevEv of cached.payload.events) {
      if (!prevEv) continue;
      if (prevEv.type === 'PushEvent' && pushEvents.length < 14) {
        if (!pushEvents.some((e) => e.id === prevEv.id)) {
          pushEvents.push(prevEv);
        }
      } else if (prevEv.type === 'CreateEvent' && createEvents.length < 10) {
        if (!createEvents.some((e) => e.id === prevEv.id)) {
          createEvents.push(prevEv);
        }
      } else if (prevEv.type !== 'PushEvent' && prevEv.type !== 'CreateEvent' && otherEvents.length < 10) {
        if (!otherEvents.some((e) => e.id === prevEv.id)) {
          otherEvents.push(prevEv);
        }
      }
    }
  }

  // Sort each category newest-first and keep a balanced set so all 4 filter tabs have rich live entries
  const sortByDateDesc = (a, b) =>
    new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime();

  pushEvents.sort(sortByDateDesc);
  createEvents.sort(sortByDateDesc);
  otherEvents.sort(sortByDateDesc);

  const balancedEvents = [
    ...pushEvents.slice(0, 14),
    ...createEvents.slice(0, 10),
    ...otherEvents.slice(0, 10),
  ].sort(sortByDateDesc);

  const contributions =
    contribResp.ok && contribResp.data
      ? contribResp.data
      : cached?.payload?.contributions || null;

  const slimRepos = sortedRepos.map(sanitizeRepo);
  const slimEvents = balancedEvents.map(sanitizeEvent);

  const payload = {
    success: true,
    username,
    isRateLimited: isRateLimited && slimEvents.length === 0,
    cached: false,
    revalidated: Boolean(forceRefresh),
    syncedAt,
    revalidatedAt: syncedAt,
    profile,
    repos: slimRepos,
    events: slimEvents,
    contributions,
    validation: {
      isValid: Boolean(profile || slimRepos.length > 0 || slimEvents.length > 0),
      consistent: true,
      checkedAt: syncedAt,
    },
  };

  if (profile || sortedRepos.length > 0 || balancedEvents.length > 0 || contribResp.ok) {
    githubCache.set(cacheKey, {
      timestamp: Date.now(),
      payload,
    });
    saveDiskGitHubCache();
  }

  return payload;
}

githubRouter.get('/contributions', async (req, res) => {
  const username = (req.query.username || 'Sachin2501').trim();
  const forceRefresh =
    req.query.refresh === '1' ||
    req.query.refresh === 'true' ||
    req.query.revalidate === '1' ||
    req.query.revalidate === 'true';

  try {
    const payload = await fetchLiveGitHubPayload(username, forceRefresh);
    return res.json(payload);
  } catch (err) {
    console.warn('[GitHub API Proxy] Error:', err.message);
    const cached = githubCache.get(username.toLowerCase());
    if (cached?.payload) {
      return res.json({ ...cached.payload, cached: true, isRateLimited: false });
    }
    return res.status(500).json({
      success: false,
      error: err.message || 'Failed to fetch live GitHub data',
    });
  }
});

githubRouter.post(
  ['/revalidate', '/contributions/revalidate', '/:username/revalidate'],
  authenticateAdmin,
  async (req, res) => {
  const username = (
    req.params.username ||
    req.body?.username ||
    req.query?.username ||
    'Sachin2501'
  ).trim();

  try {
    const payload = await fetchLiveGitHubPayload(username, true);
    return res.json({
      ...payload,
      revalidated: true,
    });
  } catch (err) {
    console.warn('[GitHub API Revalidate] Error:', err.message);
    const cached = githubCache.get(username.toLowerCase());
    if (cached?.payload) {
      return res.json({
        ...cached.payload,
        cached: true,
        revalidated: true,
        isRateLimited: false,
      });
    }
    return res.status(500).json({
      success: false,
      error: err.message || 'Failed to revalidate live GitHub data',
    });
  }
});

githubRouter.get('/:username/contributions', async (req, res) => {
  const username = (req.params.username || 'Sachin2501').trim();
  const forceRefresh =
    req.query.refresh === '1' ||
    req.query.refresh === 'true' ||
    req.query.revalidate === '1' ||
    req.query.revalidate === 'true';

  try {
    const payload = await fetchLiveGitHubPayload(username, forceRefresh);
    return res.json(payload);
  } catch (err) {
    console.warn('[GitHub API Proxy] Error:', err.message);
    const cached = githubCache.get(username.toLowerCase());
    if (cached?.payload) {
      return res.json({ ...cached.payload, cached: true, isRateLimited: false });
    }
    return res.status(500).json({
      success: false,
      error: err.message || 'Failed to fetch live GitHub data',
    });
  }
});

githubRouter.get('/:username', async (req, res) => {
  const username = (req.params.username || 'Sachin2501').trim();
  const forceRefresh =
    req.query.refresh === '1' ||
    req.query.refresh === 'true' ||
    req.query.revalidate === '1' ||
    req.query.revalidate === 'true';

  try {
    const payload = await fetchLiveGitHubPayload(username, forceRefresh);
    return res.json(payload);
  } catch (err) {
    console.warn('[GitHub API Proxy] Error:', err.message);
    const cached = githubCache.get(username.toLowerCase());
    if (cached?.payload) {
      return res.json({ ...cached.payload, cached: true, isRateLimited: false });
    }
    return res.status(500).json({
      success: false,
      error: err.message || 'Failed to fetch live GitHub data',
    });
  }
});
