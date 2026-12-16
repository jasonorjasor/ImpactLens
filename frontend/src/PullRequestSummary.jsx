import { displayTitle, fileCountCheck, pullRequestLinks, pullRequestState, shortCommit } from './pullRequest.js'

function Commit({ sha, links }) {
  const href = links?.commit(sha)
  const code = <code title={sha}>{shortCommit(sha)}</code>
  return href ? <a href={href} target="_blank" rel="noopener noreferrer">{code}</a> : code
}

export default function PullRequestHeading({ pull }) {
  const links = pullRequestLinks(pull)
  const check = fileCountCheck(pull)
  return (
    <section className="pull-summary" aria-label="Pull request">
      <p className="eyebrow">{pull.repository} · pull request #{pull.number} · {pullRequestState(pull)}{links && <>{' · '}
        <a href={links.files} target="_blank" rel="noopener noreferrer">Open on GitHub</a></>}</p>
      <h2 className="pull-title">{displayTitle(pull)}</h2>
      {check.matches === false && <p className="pull-check is-mismatch">{check.text}</p>}
    </section>
  )
}

export function PullRequestCommits({ pull }) {
  const links = pullRequestLinks(pull)
  const check = fileCountCheck(pull)
  const source = pull.is_fork
    ? (pull.head_repository ? `from the fork ${pull.head_repository}` : 'from a fork that was deleted')
    : 'from a branch in this repository'
  return (
    <dl className="pull-commits">
      <div><dt>Compared</dt><dd>merge base <Commit sha={pull.merge_base} links={links} /> → head <Commit sha={pull.head_sha} links={links} /></dd></div>
      <div><dt>Head</dt><dd><code>{pull.head_ref}</code> {source}</dd></div>
      <div><dt>Base branch</dt><dd><code>{pull.base_ref}</code> at <Commit sha={pull.base_sha} links={links} />{pull.base_sha === pull.merge_base
        ? ' (the head starts from this commit)'
        : '. The base branch moved after the head branched off, so ImpactLens compares from the merge base, as GitHub does.'}</dd></div>
      {check.matches !== false && <div><dt>Files</dt><dd>{check.text}</dd></div>}
    </dl>
  )
}
