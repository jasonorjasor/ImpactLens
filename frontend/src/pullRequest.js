const NAME = '[A-Za-z0-9_.-]+'
const PULL_PATH = new RegExp(`^/(${NAME})/(${NAME})/pull/([1-9][0-9]{0,9})(?:/(?:files|commits|checks|changes)(?:/[^/]*)?)?/?$`)
export const PULL_REQUEST_EXAMPLE = 'https://github.com/owner/repository/pull/123'

export function pullRequestLinkError(value) {
  const text = value.trim()
  if (!text) return `Enter a pull request link, such as ${PULL_REQUEST_EXAMPLE}.`
  let url
  try { url = new URL(text) } catch { return `Enter a full link that starts with https://github.com, such as ${PULL_REQUEST_EXAMPLE}.` }
  if (url.protocol !== 'https:' || !['github.com', 'www.github.com'].includes(url.host)) {
    return `Enter a public GitHub pull request link, such as ${PULL_REQUEST_EXAMPLE}.`
  }
  if (url.username || url.password) return 'Pull request links cannot include credentials.'
  if (!PULL_PATH.test(url.pathname)) return `That is not a pull request link. Use the form ${PULL_REQUEST_EXAMPLE}.`
  return ''
}

export function shortCommit(commit) {
  return (commit || '').slice(0, 7)
}

function githubBase(repository) {
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository || '') ? `https://github.com/${repository}` : null
}

export function pullRequestLinks(pull) {
  const root = githubBase(pull.repository)
  const valid = (commit) => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit || '')
  if (!root || !valid(pull.merge_base) || !valid(pull.head_sha) || !Number.isInteger(pull.number)) return null
  return {
    files: `${root}/pull/${pull.number}/files`,
    compare: `${root}/compare/${pull.merge_base}...${pull.head_sha}`,
    commit: (sha) => (valid(sha) ? `${root}/commit/${sha}` : null),
  }
}

export function pullRequestState(pull) {
  if (pull.merged) return 'Merged'
  if (pull.state === 'closed') return 'Closed without merging'
  return pull.draft ? 'Open draft' : 'Open'
}

export function fileCountCheck(pull) {
  const github = pull.github_changed_files
  const compared = pull.compared_files
  if (!Number.isInteger(github)) return { matches: null, text: `This comparison has ${compared} changed ${compared === 1 ? 'file' : 'files'}.` }
  const files = (count) => `${count} changed ${count === 1 ? 'file' : 'files'}`
  return github === compared
    ? { matches: true, text: `GitHub lists ${files(github)}; this comparison has the same ${compared}.` }
    : { matches: false, text: `GitHub lists ${files(github)}, but this comparison has ${compared}. The pull request may have changed since GitHub counted, or GitHub counted renames differently. Check the Files changed tab.` }
}

const EMOJI = /\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3|(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}(?=[\uFE0F\u{1F3FB}-\u{1F3FF}]))(?:\uFE0F|\p{Emoji_Modifier}|\u200D\p{Extended_Pictographic})*/gu
const LEADING_SYMBOLS = /^\s*(?:(?![©®™])\p{Extended_Pictographic}\s*)+/u

/** The pull request title without emoji, which many projects use as category labels. */
export function displayTitle(pull) {
  const title = (pull.title || '').replace(EMOJI, '').replace(LEADING_SYMBOLS, '').replace(/\s+/g, ' ').trim()
  return title || `Pull request #${pull.number}`
}
