// Read-only project listing metadata. Never fetch a repository's code, a script,
// an install URL, a user-supplied host, or an arbitrary redirect destination.
'use strict';

const GH_API = 'https://api.github.com';
const GF_API = 'https://api.greasyfork.org/en/scripts/';
const NAME = '[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_.-]{1,100}';
const FULL_NAME = new RegExp('^' + NAME + '$');
const GH_LINK = new RegExp('^https://github\\.com/(' + NAME + ')/?$','i');
const GF_LINK = /^https:\/\/greasyfork\.org\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?scripts\/([1-9]\d{0,14})(?:-[^/?#\s]*)?\/?$/i;
const MAX_BYTES = 256 * 1024;

function validName(s) {
  return typeof s === 'string' && FULL_NAME.test(s) && !['.', '..'].includes(s.split('/')[1]);
}

function parseProject(link) {
  if (typeof link !== 'string' || link.length > 2048 || /[\s\\\x00-\x1f\x7f]/u.test(link)) return null;
  let m = GH_LINK.exec(link);
  if (m && validName(m[1])) return {source:'github', key:m[1]};
  m = GF_LINK.exec(link);
  return m ? {source:'greasyfork', key:m[1]} : null;
}

function staleBody(response) {
  // Close a redirect/error stream rather than downloading an unnecessary payload.
  if (response.body) response.body.cancel().catch(() => {});
}

async function readJson(response) {
  if (!/^application\/(?:[\w.+-]+\+)?json(?:\s*;|$)/i.test(response.headers.get('content-type') || '') ||
      Number(response.headers.get('content-length')) > MAX_BYTES || !response.body) {
    staleBody(response);
    return null;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) { await reader.cancel(); return null; }
      chunks.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally { reader.releaseLock(); }
}

async function checkProject(link, {githubToken, fetchImpl=globalThis.fetch}={}) {
  const project = parseProject(link);
  const source = project ? project.source : 'unknown';
  const outcome = (status, reason, evidence={}) => ({status, source, reason, ...evidence});
  if (!project) return outcome('unknown','unsupported_url');
  const gh = source === 'github';
  const {key} = project;
  const headers = {'Accept': gh ? 'application/vnd.github+json' : 'application/json',
    'User-Agent':'awesome-bilibili-extra-status'};
  if (gh) {
    headers['X-GitHub-Api-Version'] = '2022-11-28';
    if (githubToken) headers.Authorization = 'Bearer ' + githubToken;
  }
  // The only possible second request is a permanent GitHub redirect directly
  // to its official numeric repository endpoint. Validate the numeric ID again
  // in the returned metadata. Temporary redirects and chains are ambiguous.
  const first = gh ? GH_API + '/repos/' + key : GF_API + key + '.json';
  const signal = AbortSignal.timeout(15000);
  const get = target => fetchImpl(target, {method:'GET',redirect:'manual',headers,signal,credentials:'omit'});
  let numericTarget;
  try {
    let response = await get(first);
    if (gh && [301,308].includes(response.status)) {
      const loc = response.headers.get('location') || '';
      staleBody(response);
      const m = /^(?:https:\/\/api\.github\.com)?\/repositories\/([1-9]\d{0,15})$/.exec(loc);
      if (!m || !Number.isSafeInteger(Number(m[1]))) return outcome('unknown','unconfirmed_redirect',{httpStatus:response.status});
      numericTarget=m[1];
      response=await get(GH_API+'/repositories/'+numericTarget);
    }
    const httpStatus=response.status;
    if (httpStatus === 404 || httpStatus === 410) {
      // Only consider a first-party repository/script metadata response, never a
      // challenge, proxy HTML, or failure at the far end of a rename. GitHub
      // deliberately gives 404 for private repos: this is NOT proof of deletion.
      const body = await readJson(response);
      const missing = typeof body === 'object' && body !== null &&
        (gh ? (httpStatus === 404 && body.message === 'Not Found' &&
          typeof body.documentation_url === 'string' && body.documentation_url.startsWith('https://docs.github.com/'))
          : (['not found','gone'].includes(String(body.error || body.message || '').toLowerCase())));
      if (!numericTarget && missing) return outcome('not_found','public_metadata_not_found',{httpStatus});
      return outcome('unknown','unconfirmed_absence',{httpStatus});
    }
    if (httpStatus !== 200) {
      if (httpStatus === 403) {
        let limited = response.headers.get('x-ratelimit-remaining') === '0' || response.headers.has('retry-after');
        if (!limited && gh) {
          const error = await readJson(response);
          limited = typeof error?.message === 'string' && /(?:secondary |api )?rate limit/i.test(error.message);
        } else staleBody(response);
        return outcome('unknown',limited ? 'rate_limited' : 'access_denied',{httpStatus});
      }
      staleBody(response);
      return outcome('unknown',httpStatus === 429 ? 'rate_limited' : httpStatus === 401 ? 'access_denied' :
        (httpStatus>=300&&httpStatus<400 ? 'unconfirmed_redirect' : 'http_error'),{httpStatus});
    }
    const body=await readJson(response);
    if (!body || !Number.isSafeInteger(body.id) || body.id<=0) return outcome('unknown','invalid_metadata',{httpStatus});
    const projectId=String(body.id);
    if (gh) {
      if (!validName(body.full_name) || body.private !== false ||
          typeof body.archived !== 'boolean' || typeof body.disabled !== 'boolean' ||
          (body.visibility !== undefined && body.visibility !== 'public')) {
        return outcome('unknown','invalid_or_nonpublic_metadata',{httpStatus});
      }
      const renamed=body.full_name.toLowerCase() !== key.toLowerCase();
      if ((numericTarget && projectId !== numericTarget) || (renamed && !numericTarget)) {
        return outcome('unknown','identity_mismatch',{httpStatus});
      }
      const canonicalUrl='https://github.com/'+body.full_name;
      const evidence={httpStatus,projectId,canonicalUrl};
      if (body.disabled) return outcome('disabled','github_disabled',evidence);
      if (body.archived) return outcome('archived','github_archived',evidence);
      if (renamed) return outcome('moved','github_permanent_id_redirect',evidence);
      return outcome('active','public_repository',evidence);
    }
    if (projectId !== key || typeof body.deleted !== 'boolean') return outcome('unknown','identity_or_state_unverified',{httpStatus});
    // Do not render user content or follow code_url or other supplied URLs.
    // Slug translations on Greasy Fork do not imply moves.
    const evidence={httpStatus,projectId,canonicalUrl:'https://greasyfork.org/scripts/'+key};
    if (body.deleted) return outcome('disabled','greasyfork_deleted',evidence);
    // Some authors intentionally deprecate a script without deleting it. A
    // matching, explicit suffix in BOTH metadata fields is required; never
    // infer discontinuation from ordinary description text or last update.
    const marker = typeof body.name === 'string' && /@Deprecated$/i.test(body.name.trim()) &&
      typeof body.version === 'string' && /^[0-9]+(?:[.][0-9]+)*@Deprecated(?:[.][0-9]{8})?$/i.test(body.version.trim());
    if (marker) return outcome('deprecated','greasyfork_author_deprecated',evidence);
    return outcome('active','public_script',evidence);
  } catch {
    return outcome('unknown',signal.aborted ? 'timeout' : 'network_or_invalid_response');
  }
}

module.exports={checkProject,parseProject};
