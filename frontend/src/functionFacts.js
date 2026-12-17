export function findChange(report, source, id) {
  return report.changed_symbols.find((item) => item.id === id && (item.change_type === 'deleted') === (source === 'base')) || null
}

/** The routes a function handles, as { method, path, registration }. */
export function findRoutes(report, source, id) {
  const summary = source === 'base' ? report.historical_impact : report
  return (summary?.affected_routes || []).filter((route) => route.symbol_id === id)
}

export function findLocations(report, source, id) {
  return (report.symbol_locations || []).filter((item) => item.source === source && item.id === id)
}

/** Where a function is defined. When several share the name, only the one that changed is certain. */
export function findLocation(report, source, id) {
  const matches = findLocations(report, source, id)
  if (matches.length < 2) return matches[0] || null
  const change = findChange(report, source, id)
  return matches.find((item) => item.line_start === change?.line_start) || null
}
