export function findChange(report, source, id) {
  return report.changed_symbols.find((item) => item.id === id && (item.change_type === 'deleted') === (source === 'base')) || null
}

/** Where a function is defined. When several share the name, only the one that changed is certain. */
export function findLocation(report, source, id) {
  const matches = (report.symbol_locations || []).filter((item) => item.source === source && item.id === id)
  if (matches.length < 2) return matches[0] || null
  const change = findChange(report, source, id)
  return matches.find((item) => item.line_start === change?.line_start) || null
}
